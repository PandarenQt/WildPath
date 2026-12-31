import {mkdirSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {contentStamp} from "./content-stamp.mjs";
import {join} from "node:path";
import {spellListsOf, PROGRESSION_TYPES, baseWeapons, bringingItems, censusNotes, creatureFormsOf, convertActor, convertItem, convertProgression, convertTable, isSrd2024, mapGrantItems,
  nameIndex, scaleTables, slugify, withLongUses, withRedirects} from "./dnd5e-to-wildpath.mjs";
import {readItemText} from "./item-text.mjs";
import {NOT_IN_SRD, srdWording} from "./srd-wording.mjs";
import {withTextFacts} from "./text-facts.mjs";
import {readPack as readPackFiles} from "./packs.mjs";
import {censusDocuments} from "../../module/helpers/conversion-notes.mjs";

/**
 * Convert the 2024 SRD from dnd5e's compendium sources into WildPath pack sources.
 *
 *   node scripts/content/convert-dnd5e-srd.mjs <extracted-dir> [--only "Name, Name"]
 *
 * - `<extracted-dir>` holds dnd5e's packs extracted with the Foundry CLI (`extractPack`): spells24, equipment24,
 *   classes24, feats24, origins24 and actors24, and content24 and tables24 for the names its links show. Extract
 *   from a copy; opening a LevelDB pack writes to it.
 * - Only documents whose own source says CC-BY-4.0 (SRD 5.2) are written: Items to packs/_source/srd-items and
 *   creatures to packs/_source/srd-creatures. Both folders are this script's own and are rewritten whole.
 * - Text dnd5e has beyond the published document gets the document's own words (srd-wording.mjs).
 * - Every note, meaning what is not automated and why, goes to docs/content/srd-conversion.md for review.
 */
const [from, ...rest] = process.argv.slice(2);
if ( !from ) throw new Error("Usage: convert-dnd5e-srd.mjs <extracted-dir> [--only \"Name, Name\"]");
const onlyIndex = rest.indexOf("--only");
const only = onlyIndex >= 0 ? new Set(rest[onlyIndex + 1].split(",").map(name => name.trim()).filter(Boolean)) : null;

// Each pack is read once: nothing here changes a source document.
const packs = new Map();
const readPack = (root, pack) => packs.get(pack) ?? packs.set(pack, readPackFiles(root, pack)).get(pack);
const ITEM_PACKS = ["equipment24", "spells24", "classes24", "feats24", "origins24"];
// Classes', subclasses', features' and species' scale values (Sneak Attack, Land's Aid, Divine Spark, Breath Weapon).
const scales = scaleTables(["classes24", "origins24", "feats24"].flatMap(pack => readPack(from, pack)));
const names = nameIndex([...ITEM_PACKS, "actors24", "content24", "tables24"].flatMap(pack => readPack(from, pack)));
const wanted = document => isSrd2024(document) && !NOT_IN_SRD.has(document._id) && (!only || only.has(document.name));
// Spells SRD 5.2.1 prints that dnd5e leaves unlicensed, by dnd5e id: cast by the SRD creatures whose stat blocks name
// them (Ice Knife: the silver dragons, Q18.1), and not shipped on their own (Q90's default).
const SRD_521_SPELLS = new Set(["phbsplIceKnife00"]);
const admitted = document => (SRD_521_SPELLS.has(document._id)
  ? {...document, system: {...document.system, source: {...document.system?.source, license: "CC-BY-4.0", rules: "2024"}}} : document);
// The spells a creature's Spellcasting casts, by id; and the class spell lists each is on (who may read its scroll).
const spells = Object.fromEntries(readPack(from, "spells24").map(admitted).filter(document => isSrd2024(document) && !NOT_IN_SRD.has(document._id)).map(document => [document._id, document]));
// A wrong folder reads as nothing: refuse before the committed packs are rewritten from it.
for ( const pack of [...ITEM_PACKS, "actors24"] ) {
  if ( !readPack(from, pack).length ) throw new Error(`${join(from, pack)} has no documents; nothing was written`);
}
const spellLists = spellListsOf(readPack(from, "content24"));
// The creatures a summon brings, by dnd5e id: the SRD's own, in this system's creature pack. Some SRD items (a
// Figurine of Wondrous Power, a Horn of Valhalla) name a creature by an older id; these are the SRD creatures those ids
// redirect to (ids only, as the DMG module's redirects give them).
const SUMMON_REDIRECTS = {"5SgVGhQBswgWRwsF": "mmNightmare00000", "8SMQl75HLjhuSeau": "mmFireElemental0", Hm4o2FgPZsdbXjLq: "mmFleshGolem0000",
  JW8bXggOMBx1S6tF: "mmBaboon00000000", MZYCPIVoBs918qGZ: "mmJackal00000000", SXXvwaLBNuzBymp3: "mmAxeBeak0000000",
  SsuCaF2fIEoDdFA3: "mmGiantBoar00000", VVXly3ue0i3YgGrB: "mmGiantOwl000000", YOqhbf8WsX0jH9Fu: "mmClayGolem00000",
  aAqfEHPiVbhMwZ6j: "mmGiantHyena0000", banHjKDMCegbUwYE: "mmAirElemental00", h052EIIUmRwJum65: "mmGriffon0000000",
  h98AuPfomEPcCibP: "mmIronGolem00000", hQt3qIahnB1Odb40: "mmGiantElk000000", kz1t6xeXVwODpYb2: "mmBerserker00000",
  namJz755U1EhvEJa: "mmWaterElemental", q1YJIeIt6rK8fCKn: "mmGiantRat000000", sApYLZj9PTZ40wJr: "mmEarthElemental",
  t8WYD7ak07X7xpx8: "mmMummy000000000", z3gSIXHHWYaHjfBT: "mmStoneGolem0000",
  // Create Undead's Ghoul, Ghasts and Wights (its text links them by these ids); the Ivory Goats' Giant Goat (its text's).
  OBujQLLPSmlJiZnL: "mmGhoul000000000", IyIybE5t2adMEVUM: "mmGhast000000000", rbyp54px2D0ql4QK: "mmWight000000000",
  BNJCponnrcqBAxpI: "mmGiantGoat00000", phbmobGiantGoat0: "mmGiantGoat00000"};
const creatures = withRedirects(Object.fromEntries(readPack(from, "actors24").filter(document => isSrd2024(document) && ["npc", "vehicle"].includes(document.type))
  .map(document => [document._id, `Compendium.wildpath.srd-creatures.Actor.${document._id}`])), SUMMON_REDIRECTS);
// The creatures a transformation may choose (Polymorph and Wild Shape the Beasts among them, Shapechange others).
const forms = creatureFormsOf(readPack(from, "actors24").filter(isSrd2024), document => creatures[document._id]);

// Its tables: only those of an SRD 5.2 magic item or spell (a table's id begins as its owner's: dmgWandOfWonderE of the
// Wand of Wonder; or its name does: Gray Bag of Tricks), never a creature's lore table, which this export does not license.
const tableOwners = [...readPack(from, "equipment24"), ...readPack(from, "spells24")].filter(isSrd2024);
const ownedTables = readPack(from, "tables24").filter(table => Array.isArray(table.results)).flatMap(table => {
  const owner = tableOwners.find(document => document._id.slice(0, 12).toLowerCase() === table._id.slice(0, 12).toLowerCase())
    ?? tableOwners.find(document => (document.name.length >= 6) && table.name.startsWith(document.name));
  return owner ? [{table, owner}] : [];
});
// An item drawing its own table when used (a Bag of Tricks): its converted table's uuid, by dnd5e id.
// The plain weapons' damage, for a magic weapon dnd5e leaves without its own (an Energy Bow's longbow).
const equipment = readPack(from, "equipment24").filter(isSrd2024);
const weapons = baseWeapons(equipment);
const tables = Object.fromEntries(ownedTables.map(({table}) => [table._id, `Compendium.wildpath.srd-tables.RollTable.${table._id}`]));
// Every table as dnd5e has it, by id, read only for the one a document embeds and rolls itself (Prismatic Spray's rays).
const rollTables = Object.fromEntries(readPack(from, "tables24").map(table => [table._id, table]));

// Where dnd5e's stat block is not the SRD's: its Troll and Troll Limb carry the Oni's Regeneration, and Loathsome Limbs,
// which happens as a turn ends, costs the troll's Action. By creature id: what its trait regains, and what to call it.
const REGENERATION = {mmTroll000000000: {name: "troll", amount: 15}, mmTrollLimb00000: {name: "limb", amount: 5}};
const corrected = document => {
  const own = REGENERATION[document._id];
  if ( !own ) return document;
  const copy = structuredClone(document);
  for ( const item of copy.items ) {
    const activities = Object.values(item.system.activities ?? {});
    if ( item.system.identifier === "loathsome-limbs" ) for ( const activity of activities ) activity.activation.type = "special";
    if ( item.system.identifier !== "regeneration" ) continue;
    item.system.description.value = `<p>The ${own.name} regains ${own.amount} Hit Points at the start of each of its turns. If the ${own.name} takes Acid or Fire damage, this trait doesn't function on the ${own.name}'s next turn. The ${own.name} dies only if it starts its turn with 0 Hit Points and doesn't regenerate.</p>`;
    for ( const activity of activities ) {
      activity.activation.condition = "starts its turn";
      activity.healing.bonus = String(own.amount);
    }
  }
  return copy;
};

const items = [];
const actors = [];
const progressions = [];
const report = [];
// Each document its stat blocks hold (convertActor's holds): those stat blocks' notes (censusDocuments).
const held = new Map();
// What each dnd5e document became here: what brings its Actions with it (gear, a feature with grants), else all its Items.
const convertedIds = new Map();
for ( const pack of ITEM_PACKS ) {
  for ( const document of readPack(from, pack).filter(wanted) ) {
    if ( !["spell", "weapon", "feat", "equipment", "consumable", "tool", "loot", "container"].includes(document.type) ) continue;
    const result = withTextFacts(withLongUses(readItemText(document, convertItem(document, {scales, pack, names, creatures, spells, forms, tables, spellLists, weapons, rollTables}),
      {passive: true})), {document});
    items.push(...result.items);
    convertedIds.set(document._id, bringingItems(result.items).map(item => item._id));
    report.push({pack, name: document.name, id: document._id, converted: result.items.map(item => `${item.name} (${kind(item)})`), notes: result.notes,
      census: censusNotes(result)});
  }
}
// An admitted spell is not shipped, but what it leaves by hand is counted once, on it, as a shipped spell's is (the
// creatures casting it leave those notes out: censusNotes).
for ( const id of SRD_521_SPELLS ) {
  const document = spells[id];
  if ( !document ) continue;
  const result = withLongUses(convertItem(document, {scales, pack: "spells24", names, creatures, spells, forms, tables, spellLists, weapons, rollTables}));
  report.push({pack: "spells24", name: document.name, id, converted: [], notes: result.notes, census: censusNotes(result)});
}
// Classes, subclasses, species and backgrounds (G8), granting what was converted above.
const uuidOf = uuid => (convertedIds.get(String(uuid).split(".").pop()) ?? []).map(id => `Compendium.wildpath.srd-items.Item.${id}`);
mapGrantItems(items, uuidOf);
const documentsById = new Map(ITEM_PACKS.flatMap(pack => readPack(from, pack)).filter(wanted).map(document => [document._id, document]));
const documentOf = uuid => documentsById.get(String(uuid).split(".").pop()) ?? null;
for ( const pack of ITEM_PACKS ) {
  for ( const document of readPack(from, pack).filter(wanted) ) {
    if ( !PROGRESSION_TYPES[document.type] ) continue;
    const result = convertProgression(document, {uuidOf, documentOf, pack, names, equipment});
    if ( !result.ok ) continue;
    progressions.push(result.item);
    report.push({pack, name: document.name, id: document._id, converted: [`${result.item.name} (${result.item.type})`], notes: result.notes,
      census: result.notes});
  }
}
for ( const document of readPack(from, "actors24").filter(wanted) ) {
  const converted = convertActor(corrected(document), {scales, pack: "actors24", names, spells, creatures, forms, tables, rollTables});
  if ( !converted.ok ) continue;
  const result = withTextFacts(withLongUses(converted), {actor: converted.actor});
  actors.push(result.actor);
  report.push({pack: "actors24", name: document.name, id: document._id, converted: [`${result.actor.name} (${result.actor.items.length} items)`],
    notes: result.notes, census: censusNotes(result)});
  for ( const id of result.holds ?? [] ) held.set(id, [...(held.get(id) ?? []), ...censusNotes(result)]);
}

const tableUuid = uuid => {
  const id = String(uuid ?? "").split(".").pop();
  if ( String(uuid).includes(".actors24.") || String(uuid).includes(".monsters.") ) return creatures[id] ?? null;
  const converted = convertedIds.get(id)?.[0];
  return converted ? `Compendium.wildpath.srd-items.Item.${converted}` : null;
};
const convertedTables = ownedTables.map(({table, owner}) => convertTable(table, {uuidOf: tableUuid, source: {system: "dnd5e",
  pack: "tables24", id: table._id, book: "SRD 5.2", license: "CC-BY-4.0", rules: "2024", owner: owner.name}}));

/** What a converted Item is: automated, manual (it spends its cost only), or a passive feature. */
function kind(item) {
  if ( (item.type === "feature") || (item.type === "gear") ) return item.type;
  return item.flags.wildpath.conversion.notes.some(note => note.startsWith("not automated")) ? "manual" : "automated";
}

for ( const documents of [items, actors, progressions, convertedTables] ) documents.splice(0, documents.length, ...documents.map(srdWording));

// Never anything but SRD 5.2 under the repository, a creature's own Items (the spells it casts) included.
for ( const document of [...items, ...actors, ...progressions, ...convertedTables].flatMap(entry => [entry, ...(entry.items ?? [])]) ) {
  const source = document.flags?.wildpath?.source;
  if ( source && ((source.license !== "CC-BY-4.0") || (source.book !== "SRD 5.2")) ) {
    throw new Error(`${document.name} is not SRD 5.2 content; nothing was written`);
  }
}
// `--only` adds or replaces its own files; a full run rewrites each folder.
const write = (folder, documents) => {
  if ( !only ) rmSync(folder, {recursive: true, force: true});
  mkdirSync(folder, {recursive: true});
  for ( const document of documents ) writeFileSync(join(folder, `${slugify(document.name)}-${document._id}.json`), `${JSON.stringify(document, null, 2)}\n`);
};
write("packs/_source/srd-items", items);
write("packs/_source/srd-creatures", actors);
write("packs/_source/srd-classes", progressions);
write("packs/_source/srd-tables", convertedTables);
// The system's content stamp: a world re-runs its re-runnable migrations when it changes (migrations.mjs).
if ( !only ) {
  const manifest = JSON.parse(readFileSync("system.json", "utf8"));
  const stamp = contentStamp([...items, ...actors, ...progressions, ...convertedTables]);
  if ( manifest.flags?.wildpath?.contentStamp !== stamp ) {
    manifest.flags = {...(manifest.flags ?? {}), wildpath: {...(manifest.flags?.wildpath ?? {}), contentStamp: stamp}};
    writeFileSync("system.json", `${JSON.stringify(manifest, null, 2)}\n`);
  }
}

const counts = items.reduce((total, item) => ({...total, [kind(item)]: (total[kind(item)] ?? 0) + 1}), {});
const rows = report.sort((a, b) => a.name.localeCompare(b.name)).map(entry => `| ${entry.name} | ${entry.pack} | ${entry.converted.join(", ") || "—"} | ${
  entry.notes.join("; ").replaceAll("|", "\\|") || "—"} |`);
mkdirSync("docs/content", {recursive: true});
// What the gap census counts (scripts/content/gap-census.mjs), as a book package's conversion-notes.json: each document's
// notes by its name and dnd5e id, but those it repeats from a spell it casts (counted on that spell), and a document a stat
// block holds with all its notes (counted on the stat block).
if ( !only ) writeFileSync("docs/content/srd-conversion-notes.json", `${JSON.stringify(Object.fromEntries(censusDocuments(Object.fromEntries(report
  .filter(entry => entry.census.length).map(entry => [`${entry.name} [${entry.id}]`, entry.census])), held)), null, 2)}
`);
if ( !only ) writeFileSync("docs/content/srd-conversion.md", `# SRD 5.2 conversion report

Generated by \`scripts/content/convert-dnd5e-srd.mjs\`; do not edit by hand. Each row is a dnd5e document whose source
says CC-BY-4.0, what it became, and what WildPath does not automate. An **automated** Action resolves fully; a **manual**
Action spends its cost (an Action, a Reaction, a spell slot) and its description says the rest; a **feature** is a
passive ability with its text. Descriptions are the SRD's own text, copied as placeholders.

Items: ${counts.automated ?? 0} automated, ${counts.manual ?? 0} manual, ${counts.feature ?? 0} features. Creatures: ${actors.length}.

This work includes material from the System Reference Document 5.2 ("SRD 5.2") by Wizards of the Coast LLC, available at
https://www.dndbeyond.com/srd. The SRD 5.2 is licensed under the Creative Commons Attribution 4.0 International License,
available at https://creativecommons.org/licenses/by/4.0/legalcode.

| Document | dnd5e pack | WildPath | Not automated |
| --- | --- | --- | --- |
${rows.join("\n")}
`);
console.log(`Items: ${JSON.stringify(counts)}; creatures: ${actors.length}; from ${report.length} SRD documents`);
