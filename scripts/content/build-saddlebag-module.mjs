import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join, resolve} from "node:path";
import {compilePack, extractPack} from "@foundryvtt/foundryvtt-cli";
import {insideRepository} from "./local-module.mjs";
import {readPack} from "./packs.mjs";
import {nameKey, toDnd5e} from "./saddlebag-to-dnd5e.mjs";

/**
 * Write a local dnd5e module of a Griffon's Saddlebag book the maintainer owns as a PDF, for convert-dnd5e-module.mjs to
 * convert like the publisher's own modules of the other books.
 *
 *   python scripts/content/read-saddlebag-pdf.py <book.pdf> <read folder>
 *   node scripts/content/build-saddlebag-module.mjs <read folder> --book "Three" --srd <extracted dnd5e packs> [--data <Foundry Data folder>]
 *   node scripts/content/convert-dnd5e-module.mjs the-griffons-saddlebag-book-three-magic-items --srd <extracted dnd5e packs>
 *
 * It writes `<Foundry Data>/modules/the-griffons-saddlebag-book-<n>-magic-items`: the book's text and art, for personal use,
 * so never inside this repository. Spells the SRD lacks are linked to an installed Player's Handbook module.
 */
const [folder, ...rest] = process.argv.slice(2);
const option = name => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : null);
const number = option("--book"), srd = option("--srd");
if ( !folder || !number || !srd ) throw new Error("Usage: build-saddlebag-module.mjs <read folder> --book <Three> --srd <extracted dnd5e packs> [--data <Foundry Data folder>]");
const data = resolve(option("--data") ?? join(process.env.LOCALAPPDATA ?? "", "FoundryVTT", "Data"));
const id = `the-griffons-saddlebag-book-${number.toLowerCase()}-magic-items`;
const target = join(data, "modules", id);
if ( insideRepository(target) ) throw new Error(`Refusing to write ${target}: it is inside this repository.`);

const work = mkdtempSync(join(tmpdir(), `${id}-`));
process.on("exit", () => rmSync(work, {recursive: true, force: true}));
const gear = {};
for ( const document of readPack(srd, "equipment24") ) {
  const base = document.system?.type?.baseItem;
  if ( base && ["weapon", "equipment"].includes(document.type) && !document.system.rarity && !(document.system.properties ?? []).includes("mgc") ) gear[base] ??= document;
}
const spells = Object.fromEntries(readPack(srd, "spells24").filter(document => document.type === "spell")
  .map(document => [nameKey(document.name), {name: document.name, uuid: `Compendium.dnd5e.spells24.Item.${document._id}`}]));
if ( !Object.keys(gear).length || !Object.keys(spells).length ) throw new Error(`${srd} has no equipment24 or no spells24; nothing was written`);
const handbook = join(data, "modules", "dnd-players-handbook", "packs", "spells");
if ( existsSync(handbook) ) {
  // A copy: opening a LevelDB pack writes to it.
  cpSync(handbook, join(work, "db"), {recursive: true});
  await extractPack(join(work, "db"), join(work, "handbook"), {log: false});
  for ( const document of readPack(work, "handbook") ) if ( document.type === "spell" ) {
    spells[nameKey(document.name)] ??= {name: document.name, uuid: `Compendium.dnd-players-handbook.spells.Item.${document._id}`};
  }
}

const title = `The Griffon's Saddlebag, Book ${number} Magic Items`;
const items = JSON.parse(readFileSync(join(folder, "items.json"), "utf8"));
const documents = items.flatMap(item => toDnd5e(item, {gear, spells, images: `modules/${id}/images`, book: `The Griffon's Saddlebag, Book ${number}`}));
const ids = new Set(documents.map(document => document._id));
if ( ids.size !== documents.length ) throw new Error("Two items have one id; nothing was written");

const source = join(work, "items");
mkdirSync(source);
for ( const document of documents ) writeFileSync(join(source, `${document._id}.json`), JSON.stringify({...document, _key: `!items!${document._id}`,
  effects: document.effects.map(effect => ({...effect, _key: `!items.effects!${document._id}.${effect._id}`}))}));
const fresh = join(work, "module");
await compilePack(source, join(fresh, "packs", "items"), {log: false});
cpSync(join(folder, "images"), join(fresh, "images"), {recursive: true});
writeFileSync(join(fresh, "module.json"), `${JSON.stringify({id, title, version: "1.0.0",
  description: `${title}, read on this computer from the maintainer's own PDF. For personal use only: do not share or publish it.`,
  compatibility: {minimum: "14", verified: "14.369"}, relationships: {systems: [{id: "dnd5e", type: "system"}]},
  packs: [{name: "items", label: title, path: "packs/items", type: "Item", system: "dnd5e"}]}, null, 2)}\n`);
// The old one is set aside first: that fails, changing nothing, while Foundry holds it open.
if ( existsSync(target) ) renameSync(target, join(work, "old"));
cpSync(fresh, target, {recursive: true});
const kinds = documents.flatMap(document => Object.values(document.system.activities)).reduce((all, {type}) => ({...all, [type]: (all[type] ?? 0) + 1}), {});
console.log(`${target}: ${items.length} items as ${documents.length} documents, activities ${JSON.stringify(kinds)}, ${documents.filter(document => document.effects.length).length} with passive effects`);
