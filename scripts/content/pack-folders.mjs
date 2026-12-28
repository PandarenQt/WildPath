import {createHash} from "node:crypto";
import {CREATURE_TYPE_IDS} from "../../module/helpers/rule-builder.mjs";
import {spellBaseLevel} from "../../module/helpers/spellcasting.mjs";

/**
 * The folders a compendium shows its converted documents in, made when a pack is compiled (build-packs.mjs,
 * local-module.mjs) and never stored in packs/_source: a document keeps its id, name and content, so links, Refresh items
 * and the content stamp know nothing of folders. A folder's id comes from its pack and path, so a rebuild keeps it.
 */

const TYPE_FOLDERS = {class: "Classes", subclass: "Subclasses", species: "Species", background: "Backgrounds", facility: "Bastion Facilities"};
const RARITIES = {common: "Common", uncommon: "Uncommon", rare: "Rare", veryRare: "Very Rare", legendary: "Legendary", artifact: "Artifact"};
const FEATS = {origin: "Origin", general: "General", fightingStyle: "Fighting Style", epicBoon: "Epic Boon"};
const CREATURES = {...Object.fromEntries(CREATURE_TYPE_IDS.map(type => [type, `${type[0].toUpperCase()}${type.slice(1)}s`])),
  fey: "Fey", undead: "Undead", monstrosity: "Monstrosities"};
/** What an object brings with it (its Actions, its other attacks, the spells it casts), under the object's own name or like it. */
const BROUGHT = ["Actions Items Bring"];
const DUPLICATES = ["Duplicates"];

const sourceOf = document => document.flags?.wildpath?.source ?? {};
const idOf = uuid => String(uuid).split(".").pop();
const isObject = document => ["weapon", "equipment", "consumable", "tool", "loot", "container"].includes(sourceOf(document).type) || (document.type === "gear");

/** What the folder rules read across documents: who brings an Item, which class or species gives it, a spell's level. */
function relations(documents) {
  const byId = new Map(documents.map(document => [document._id, document]));
  const kin = Map.groupBy(documents.filter(document => sourceOf(document).id && !sourceOf(document).castBy), document => sourceOf(document).id);
  const givers = new Map();
  // A class's features, a subclass's under its class; then what those features bring or were converted beside.
  const give = (id, giver) => {
    const document = byId.get(id);
    if ( !document || givers.get(id)?.has(giver) ) return;
    givers.set(id, (givers.get(id) ?? new Set()).add(giver));
    const steps = (document.system?.advancement ?? []).flatMap(step => step.items ?? []);
    for ( const next of [...(document.flags?.wildpath?.grants ?? []), ...steps, ...(kin.get(sourceOf(document).id) ?? []).map(entry => entry._id)] ) give(idOf(next), giver);
  };
  const classes = new Map(documents.filter(document => document.type === "class").map(document => [document.system.identifier, document.name]));
  for ( const document of documents.filter(entry => ["class", "subclass", "species"].includes(entry.type)) ) {
    const giver = (document.type === "species") ? "Species Traits" : (classes.get(document.system.classIdentifier ?? document.system.identifier) ?? document.name);
    for ( const uuid of (document.system.advancement ?? []).flatMap(step => step.items ?? []) ) give(idOf(uuid), giver);
  }
  // An object's own entry: its gear, else the one that kept its source's id. Its other entries come with it.
  const mainOf = document => {
    const all = kin.get(sourceOf(document).id) ?? [document];
    return all.find(entry => entry.type === "gear") ?? all.find(entry => entry._id === sourceOf(entry).id) ?? all[0];
  };
  const brought = new Set(documents.filter(isObject).flatMap(document => document.flags?.wildpath?.grants ?? []));
  const levelOf = document => Math.max(0, ...(kin.get(sourceOf(document).id) ?? []).map(entry => spellBaseLevel(entry.system?.definition) ?? 0));
  return {givers, mainOf, brought, levelOf};
}

/** The names of the folders a document lies in, outermost first; none for the pack's top level. */
function folderPath(document, {givers, mainOf, brought, levelOf}) {
  const source = sourceOf(document);
  if ( document.type === "vehicle" ) return ["Vehicles"];
  if ( document.type === "npc" ) return [CREATURES[document.system?.details?.type] ?? "Other Creatures and Objects"];
  if ( TYPE_FOLDERS[document.type] ) return [TYPE_FOLDERS[document.type]];
  // Roll tables and the guide, which have no type, and what came from no dnd5e document (the WildPath Actions).
  if ( !document.type || !source.id ) return [];
  const given = [...(givers.get(document._id) ?? [])];
  if ( source.castBy ) return given.length ? ["Class Features", given.length === 1 ? given[0] : "Several Classes"] : BROUGHT;
  if ( source.type === "spell" ) return ["Spells", levelOf(document) ? `Level ${levelOf(document)}` : "Cantrips"];
  if ( FEATS[source.subtype] ) return ["Feats", FEATS[source.subtype]];
  if ( given.includes("Species Traits") ) return ["Species Traits"];
  if ( given.length ) return ["Class Features", (given.length === 1) ? given[0] : "Several Classes"];
  if ( !isObject(document) ) return ["Class Features", "Other"];
  if ( brought.has(document._id) || (mainOf(document) !== document) ) return BROUGHT;
  const rarity = RARITIES[document.system?.rarity || document.flags?.wildpath?.rarity];
  if ( rarity ) return ["Magic Items", rarity];
  if ( source.type === "weapon" ) return ["Weapons"];
  if ( document.system?.armor ) return ["Armor"];
  return [(source.type === "tool") ? "Tools" : "Adventuring Gear"];
}

/** A folder's id: the same for the same pack and path on every build. */
const folderId = (pack, path) => createHash("sha1").update(`folder:${pack}:${path.join("/")}`).digest("hex").slice(0, 16);

/**
 * Each pack's documents with their `folder`, and the pack's Folder documents, ready to compile.
 * @param {Record<string, {type: string, documents: object[]}>} packs Every pack built together, by its full name (its id
 *   in Foundry), with its document type: a class pack says whose the features of an Item pack are.
 * @returns {Record<string, object[]>} By the same names; the documents given are not changed.
 */
export function withFolders(packs) {
  const related = relations(Object.values(packs).flatMap(({documents}) => documents));
  return Object.fromEntries(Object.entries(packs).map(([pack, {type, documents}]) => {
    const paths = new Map(documents.map(document => [document, folderPath(document, related)]));
    // The same object again (a Tinderbox in each equipment pack) is kept, as worlds and other documents link to it, but
    // aside. dnd5e's own entry has a book's prefix in its id, its copies inside a container a random one.
    const shown = Map.groupBy(documents.filter(document => isObject(document) && (paths.get(document) !== BROUGHT)),
      document => JSON.stringify([document.name, document.type]));
    for ( const copies of shown.values() ) {
      const kept = copies.find(document => /^(phb|dmg)/u.test(sourceOf(document).id)) ?? copies[0];
      for ( const copy of copies ) if ( copy !== kept ) paths.set(copy, DUPLICATES);
    }
    const folders = new Map();
    const place = path => {
      if ( !path.length ) return null;
      const id = folderId(pack, path);
      if ( !folders.has(id) ) folders.set(id, {_id: id, _key: `!folders!${id}`, name: path.at(-1), type, folder: place(path.slice(0, -1)),
        sorting: "a", sort: 0, color: null, description: "", flags: {}});
      return id;
    };
    const placed = documents.map(document => ({...document, folder: place(paths.get(document))}));
    return [pack, [...folders.values(), ...placed]];
  }));
}
