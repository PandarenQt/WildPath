import {cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {extractPack} from "@foundryvtt/foundryvtt-cli";
import {applyAuthored} from "./authored.mjs";
import {spellListsOf, convertTable, PROGRESSION_TYPES, baseWeapons, bringingItems, censusNotes, creatureFormsOf, convertActor, convertFacility, convertItem, convertProgression, isSrd2024, legacyCreatureIds, mapGrantItems, nameIndex, scaleTables,
  withKnownActivations, withLongUses, withRedirects} from "./dnd5e-to-wildpath.mjs";
import {readItemText} from "./item-text.mjs";
import {readPack} from "./packs.mjs";
import {withOwnTraits} from "./saddlebag-to-dnd5e.mjs";

/**
 * What finds the SRD pack Items a dnd5e system document became, by its uuid, as the SRD run maps them (bringingItems).
 * `names`: each document's name by id.
 */
export function srdItemUuids(names, root="packs/_source") {
  const made = new Map();
  for ( const item of readPack(root, "srd-items") ) {
    // A spell an item or feature casts has the spell's id, and only the name of what casts it.
    const {id, castBy} = item.flags?.wildpath?.source ?? {};
    made.set(castBy ?? id, [...(made.get(castBy ?? id) ?? []), item]);
  }
  return uuid => {
    const id = String(uuid).split(".").pop();
    // Its first Item keeps its id (a weapon's main attack), whatever the folder's order.
    const items = [...(made.get(id) ?? []), ...(made.get(names[id]) ?? [])].sort((a, b) => (b._id === id) - (a._id === id));
    return bringingItems(items).map(item => `Compendium.wildpath.srd-items.Item.${item._id}`);
  };
}

/**
 * Everything a dnd5e content module converts to, nothing written but a temporary folder (convert-dnd5e-module.mjs writes the
 * package, authored-work.mjs the work lists): its `items`, `actors`, `progressions`, `tables` and `notes`, the notes its
 * stat blocks `held`, and `converted`, each of its Items as `[dnd5e document, its result]`. `srd`: the extracted SRD packs.
 * `authored`: its authored rules by dnd5e id (readAuthored in authored.mjs), applied last.
 */
export async function convertModule(moduleId, {data, srd=null, authored=null}) {
  const source = join(data, "modules", moduleId);
  const manifest = JSON.parse(readFileSync(join(source, "module.json"), "utf8"));

  // Copy and extract every pack: opening a LevelDB pack writes to it, so the source module is never opened.
  const work = mkdtempSync(join(tmpdir(), `wildpath-${moduleId}-`));
  // The extracted book is removed however the run ends, a failed one too.
  process.on("exit", () => rmSync(work, {recursive: true, force: true}));
  const extracted = join(work, "json");
  for ( const pack of manifest.packs ?? [] ) {
    if ( !["Item", "Actor", "JournalEntry", "RollTable"].includes(pack.type) ) continue;
    cpSync(join(source, pack.path), join(work, "db", pack.name), {recursive: true});
    await extractPack(join(work, "db", pack.name), join(extracted, pack.name), {log: false});
  }
  const saddlebag = moduleId.startsWith("the-griffons-saddlebag-");
  const documents = pack => readPack(extracted, pack.name).map(withKnownActivations).map(document => (saddlebag ? withOwnTraits(document) : document));
  const all = (manifest.packs ?? []).flatMap(documents);
  const srdDocuments = srd ? ["classes24", "spells24", "equipment24", "feats24", "origins24", "actors24", "content24"].flatMap(pack => readPack(srd, pack)) : [];
  const names = nameIndex([...srdDocuments, ...all]);
  // The spells the other installed books hold (a Monster Manual creature's Player's Handbook spell), read the same way.
  const otherBooks = ["dnd-players-handbook", "dnd-dungeon-masters-guide", "dnd-monster-manual", "dnd-tashas-cauldron", "dnd-xanathars-guide"]
    .filter(id => (id !== moduleId) && existsSync(join(data, "modules", id, "module.json")));
  const otherItems = [];
  for ( const id of otherBooks ) {
    const other = JSON.parse(readFileSync(join(data, "modules", id, "module.json"), "utf8"));
    for ( const pack of (other.packs ?? []).filter(entry => entry.type === "Item") ) {
      const name = `${id}--${pack.name}`;
      cpSync(join(data, "modules", id, pack.path), join(work, "db", name), {recursive: true});
      await extractPack(join(work, "db", name), join(extracted, name), {log: false});
      otherItems.push(...readPack(extracted, name));
    }
  }
  const otherSpells = otherItems.filter(document => document.type === "spell");
  // Class scales: the other books' too (a Tasha's maneuver's superiority die is the Player's Handbook Battle Master's), the
  // SRD's and then the book's own winning a scale both name.
  const scales = scaleTables([...otherItems, ...srdDocuments, ...all]);
  // The spells a creature's Spellcasting casts, by id (the book's own, the other books' and the SRD's).
  const spells = Object.fromEntries([...otherSpells, ...srdDocuments, ...all].filter(document => document.type === "spell")
    .map(document => [document._id, document]));
  // The creatures a summon brings, by dnd5e id: the book's own (its creatures pack), else the SRD's, its vehicles too
  // (a Folding Boat's Rowboat, as the SRD run has them); an old id the book
  // redirects (its scripts/redirects.mjs) brings the one it points to.
  const redirects = existsSync(join(source, "scripts", "redirects.mjs")) ? readFileSync(join(source, "scripts", "redirects.mjs"), "utf8") : "";
  // A 2014 book's summons name the 2014 SRD's creatures (`monsters`, when it was extracted too): the 2024 ones of that name.
  const srdCreatures = srdDocuments.filter(document => ["npc", "vehicle"].includes(document.type) && isSrd2024(document));
  const legacyIds = (srd && existsSync(join(srd, "monsters"))) ? legacyCreatureIds(readPack(srd, "monsters"), srdCreatures) : {};
  const creatures = withRedirects(withRedirects(Object.fromEntries([
    ...srdCreatures.map(document => [document._id, `Compendium.wildpath.srd-creatures.Actor.${document._id}`]),
    ...(manifest.packs ?? []).filter(pack => pack.type === "Actor").flatMap(documents).filter(document => document.type === "npc")
      .map(document => [document._id, `Compendium.wildpath-${moduleId}.creatures.Actor.${document._id}`])]), redirects), legacyIds);
  // The creatures a transformation may choose (Polymorph and Wild Shape the Beasts among them): the SRD's and the book's own.
  const forms = creatureFormsOf([...srdDocuments.filter(isSrd2024), ...(manifest.packs ?? []).filter(pack => pack.type === "Actor").flatMap(documents)],
    document => creatures[document._id]).filter(form => form.uuid);
  // Each document's uses by id (a formula): an enchantment's limit is the uses of the Item it spends (Infuse Item).
  const usesOf = Object.fromEntries(all.filter(document => (typeof document.system?.uses?.max === "string") && document.system.uses.max)
    .map(document => [document._id, document.system.uses.max]));
  // The class spell lists each spell is on: the SRD's, and the book's own pages (a Player's Handbook's).
  const spellLists = spellListsOf([...(srd ? readPack(srd, "content24") : []), ...all.filter(document => Array.isArray(document.pages))]);
  // The tables its spells and items link (Confusion's behavior), by dnd5e id: the SRD's converted ones, then the book's own.
  const srdTables = existsSync("packs/_source/srd-tables") ? readdirSync("packs/_source/srd-tables").map(file =>
    JSON.parse(readFileSync(join("packs/_source/srd-tables", file), "utf8"))._id).map(id => [id, `Compendium.wildpath.srd-tables.RollTable.${id}`]) : [];
  const tableIds = Object.fromEntries([...srdTables, ...(manifest.packs ?? []).filter(pack => pack.type === "RollTable").flatMap(documents)
    .filter(table => table.results?.length).map(table => [table._id, `Compendium.wildpath-${moduleId}.tables.RollTable.${table._id}`])]);
  // Every table as dnd5e has it (the SRD's, then the book's own), read only for one a document embeds and rolls itself.
  const rollTables = Object.fromEntries([...(srd ? readPack(srd, "tables24") : []), ...(manifest.packs ?? []).filter(pack => pack.type === "RollTable")
    .flatMap(documents)].map(table => [table._id, table]));
  const options = {scales, names, licensed: () => true, book: manifest.title, images: ["icons/", `modules/${moduleId}/`], spells, creatures, forms,
    usesOf, spellLists, weapons: baseWeapons([...srdDocuments, ...all]), tables: tableIds, rollTables};

  const items = [];
  const sources = [];
  const actors = [];
  const progressions = [];
  const notes = [];
  // Each document its stat blocks hold (convertActor's holds): those stat blocks' notes (censusDocuments).
  const held = new Map();
  // What each of the book's documents became: its gear (which brings its Actions), else all its Items.
  const convertedIds = new Map();
  for ( const pack of manifest.packs ?? [] ) {
    for ( const document of documents(pack) ) {
      if ( (pack.type === "Item") && ["spell", "weapon", "feat", "equipment", "consumable", "tool", "loot", "container"].includes(document.type) ) {
        const converted = convertItem(document, {...options, pack: pack.name});
        // What its own text says beyond its data, for an item the SRD run does not convert (item-text.mjs).
        const read = isSrd2024(document) ? converted : withLongUses(readItemText(document, converted));
      const result = authored ? applyAuthored(document, read, authored) : read;
      sources.push([document, result]);
        items.push(...result.items);
        const gear = result.items.filter(item => item.type === "gear");
        convertedIds.set(document._id, (gear.length ? gear : result.items).map(item => item._id));
        notes.push([`${document.name} [${document._id}]`, censusNotes(result)]);
      } else if ( (pack.type === "Item") && (document.type === "facility") ) {
        const result = convertFacility(document, {...options, pack: pack.name});
        if ( result.ok ) items.push(result.item);
      } else if ( (pack.type === "Actor") && (document.type === "npc") ) {
        const converted = convertActor(document, {...options, pack: pack.name});
        if ( !converted.ok ) continue;
        const result = isSrd2024(document) ? converted : withLongUses(converted);
        actors.push(result.actor);
        notes.push([`${document.name} [${document._id}]`, censusNotes(result)]);
        for ( const id of result.holds ?? [] ) held.set(id, [...(held.get(id) ?? []), ...censusNotes(result)]);
      }
    }
  }

  // Classes, subclasses, species and backgrounds (G8): what they grant is the book's own converted Items, else the SRD's.
  const srdUuids = srdItemUuids(names);
  const uuidOf = uuid => {
    const id = String(uuid).split(".").pop();
    if ( convertedIds.has(id) ) return convertedIds.get(id).map(entry => `Compendium.wildpath-${moduleId}.items.Item.${entry}`);
    return String(uuid).startsWith("Compendium.dnd5e.") ? srdUuids(uuid) : [];
  };
  mapGrantItems(items, uuidOf);
  const documentsById = new Map(sources.map(([document]) => [document._id, document]));
  const documentOf = uuid => documentsById.get(String(uuid).split(".").pop()) ?? null;
  for ( const pack of manifest.packs ?? [] ) {
    if ( pack.type !== "Item" ) continue;
    for ( const document of documents(pack) ) {
      if ( !PROGRESSION_TYPES[document.type] ) continue;
      const result = convertProgression(document, {...options, uuidOf, documentOf, pack: pack.name,
        equipment: [...all, ...srdDocuments.filter(isSrd2024)]});
      if ( !result.ok ) continue;
      // A third-party book, for the level-up dialog's source settings.
      if ( saddlebag ) result.item.flags.wildpath.source.thirdParty = true;
      progressions.push(result.item);
      notes.push([`${document.name} [${document._id}]`, result.notes]);
    }
  }

  // The book's roll tables (the DMG's Bastion Events, treasure, ...): a result linking an Item converted here points to it.
  const tables = (manifest.packs ?? []).filter(pack => pack.type === "RollTable").flatMap(documents)
    .filter(table => table.results?.length).map(table => convertTable(table, {source: {system: "dnd5e", book: manifest.title},
      uuidOf: uuid => uuidOf(uuid)[0] ?? null}));
  return {manifest, items, actors, progressions, tables, notes, held, converted: sources};
}
