import {existsSync} from "node:fs";
import {join, resolve} from "node:path";
import {authoredReport, readAuthored} from "./authored.mjs";
import {contentStamp} from "./content-stamp.mjs";
import {censusDocuments} from "../../module/helpers/conversion-notes.mjs";
import {insideRepository, writeLocalModule} from "./local-module.mjs";
import {convertModule} from "./module-conversion.mjs";

/**
 * Convert a dnd5e content module the maintainer owns (a Player's Handbook, a Monster Manual) into a local WildPath
 * module package: `<Foundry Data>/modules/wildpath-<module>`, with an Items pack and a Creatures pack.
 *
 *   node scripts/content/convert-dnd5e-module.mjs <module-id> [--data <Foundry Data folder>] [--srd <extracted dnd5e packs>] [--authored <folder>]
 *
 * - The source module's packs are copied to a temporary folder and extracted there; the module itself is only read.
 * - The package is personal: it is written outside this repository (the script refuses a path inside it) and must
 *   never be committed or shared. Its documents keep the source module's art paths, which Foundry serves locally.
 * - `--srd` adds the extracted SRD packs (convert-dnd5e-srd.mjs) for class scale values and link names.
 * - `--authored` is the folder of its authored rules (authored.mjs), by default `<Data>/wildpath-authored/<module-id>`; none
 *   when there is no such folder.
 * - Enable the package in the world after Foundry next scans its modules (return to setup and launch the world).
 */
const [moduleId, ...rest] = process.argv.slice(2);
if ( !moduleId ) throw new Error("Usage: convert-dnd5e-module.mjs <module-id> [--data <Foundry Data folder>] [--srd <extracted dnd5e packs>] [--authored <folder>]");
const option = name => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : null);
const data = resolve(option("--data") ?? join(process.env.LOCALAPPDATA ?? "", "FoundryVTT", "Data"));
const target = join(data, "modules", `wildpath-${moduleId}`);
if ( insideRepository(target) ) throw new Error(`Refusing to write ${target}: it is inside this repository.`);
const authored = readAuthored(resolve(option("--authored") ?? join(data, "wildpath-authored", moduleId)));
const {manifest, items, actors, progressions, tables, notes, held} = await convertModule(moduleId, {data, srd: option("--srd"), authored});
if ( authored ) console.log(authoredReport(authored));

// The package: its manifest, its packs and its notes (local-module.mjs: validated, then swapped in).
await writeLocalModule({target, id: `wildpath-${moduleId}`, title: `WildPath: ${manifest.title}`,
  description: `${manifest.title}, converted on this computer for the WildPath system. For personal use only: do not share or publish it.`,
  version: manifest.version ?? "1.0.0",
  packs: [["items", "Item", items, `${manifest.title}: Spells, Equipment and Features`], ["creatures", "Actor", actors, `${manifest.title}: Creatures`],
    ["classes", "Item", progressions, `${manifest.title}: Classes and Origins`], ["tables", "RollTable", tables, `${manifest.title}: Tables`]],
  // Its content stamp: a world re-runs its re-runnable migrations when it changes (migrations.mjs).
  flags: {convertedFrom: moduleId, sourceVersion: manifest.version ?? null,
    contentStamp: contentStamp([...items, ...actors, ...progressions, ...tables])}, notes: censusDocuments(Object.fromEntries(notes), held)});
const kinds = items.reduce((total, item) => {
  const kind = ["feature", "gear"].includes(item.type) ? item.type : (item.flags.wildpath.conversion.notes.some(note => note.startsWith("not automated")) ? "manual" : "automated");
  return {...total, [kind]: (total[kind] ?? 0) + 1};
}, {});
console.log(`${target}: Items ${JSON.stringify(kinds)}, creatures ${actors.length}, tables ${tables.length}${existsSync(join(target, "module.json")) ? "" : " (no manifest!)"}`);
