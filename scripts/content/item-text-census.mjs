import {cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {convertItem, nameIndex, scaleTables, stableId, withKnownActivations} from "./dnd5e-to-wildpath.mjs";
import {readItemText} from "./item-text.mjs";
import {withOwnTraits} from "./saddlebag-to-dnd5e.mjs";

/**
 * What the item-text readers (item-text.mjs) still leave by hand, and what each read:
 *
 *   node scripts/content/item-text-census.mjs <source>... [--show <reader id>] [--unread <passive|triggered|activated>] [--limit <n>] [--clauses]
 *
 * A source is a converted module's folder (its packs are copied to a temporary folder and read there), a JSON list of
 * converted items (`[{name, type, system or sys, flags}]`), or a folder of extracted dnd5e documents, converted here first
 * (without spells, creatures and tables, so what needs those stays by hand). Nothing is written but that temporary folder.
 * - With no option: the by-hand Actions before and after, and the commonest unread clause shapes.
 * - `--show <reader id>`: each clause that reader read, with what it made. `--unread <kind>`: the unread clauses themselves.
 * - `--clauses`: every clause of every item with its state, for checking how texts are cut.
 */
const args = process.argv.slice(2);
const option = name => (args.includes(name) ? args.splice(args.indexOf(name), 2)[1] : null);
const show = option("--show"), unread = option("--unread"), limit = Number(option("--limit") ?? 60);
const everyClause = args.includes("--clauses");
const sources = args.filter(arg => !arg.startsWith("--"));
if ( !sources.length ) throw new Error("Usage: item-text-census.mjs <converted module, JSON list or extracted folder>... [--show <reader id>] [--unread <kind>] [--limit <n>] [--clauses]");

const jsonsIn = folder => readdirSync(folder, {recursive: true}).filter(file => String(file).endsWith(".json"))
  .map(file => JSON.parse(readFileSync(join(folder, String(file)), "utf8")));

/** Converted Items as `[document, result]` pairs, one per dnd5e document they came from. */
function grouped(items) {
  const groups = new Map(), casts = [];
  for ( const [index, item] of items.entries() ) {
    const source = item.flags?.wildpath?.source;
    const system = item.system ?? item.sys;
    if ( !source?.id || !system || item.actor ) continue;
    const key = `${item.b ?? ""}:${source.id}`;
    if ( source.castBy ) { casts.push([item, index, system]); continue; }
    if ( !groups.has(key) ) groups.set(key, {source, items: []});
    groups.get(key).items.push({...item, _id: item._id ?? stableId(`${key}:${index}`), system: structuredClone(system), flags: structuredClone(item.flags)});
  }
  const documents = [...groups.values()].map(({source, items: own}) => {
    const gear = own.find(item => item.type === "gear");
    const notes = [...new Set(own.flatMap(item => item.flags.wildpath.conversion?.notes ?? []))];
    return [{_id: source.id, name: gear?.name ?? own.map(item => item.name.split(/ \(|: /)[0]).sort((a, b) => a.length - b.length)[0], type: source.type, system: {}}, {ok: true, items: own, notes}];
  });
  // An item's spells are its own Actions, though their source is the spell's.
  const named = new Map(documents.map(([document, result]) => [document.name, result]));
  for ( const [item, index, system] of casts ) {
    const {source} = item.flags.wildpath, own = {...item, _id: item._id ?? stableId(`cast:${index}`), system: structuredClone(system), flags: structuredClone(item.flags)};
    const caster = named.get(source.castBy);
    if ( caster ) caster.items.push(own);
    else documents.push([{_id: source.id, name: item.name, type: source.type, system: {}}, {ok: true, items: [own], notes: []}]);
  }
  return documents;
}

async function read(source) {
  if ( source.endsWith(".json") ) return grouped(JSON.parse(readFileSync(source, "utf8")));
  const files = readdirSync(source);
  if ( files.includes("module.json") ) {
    const {extractPack} = await import("@foundryvtt/foundryvtt-cli");
    const work = mkdtempSync(join(tmpdir(), "wildpath-item-text-"));
    try {
      const packs = JSON.parse(readFileSync(join(source, "module.json"), "utf8")).packs.filter(pack => pack.type === "Item");
      for ( const pack of packs ) {
        cpSync(join(source, pack.path), join(work, "db", pack.name), {recursive: true});
        await extractPack(join(work, "db", pack.name), join(work, "json", pack.name), {log: false});
      }
      return grouped(jsonsIn(join(work, "json")));
    } finally {
      rmSync(work, {recursive: true, force: true});
    }
  }
  const documents = jsonsIn(source).filter(document => document.system).map(withKnownActivations).map(withOwnTraits);
  const options = {names: nameIndex(documents), scales: scaleTables(documents), licensed: () => true, book: "census"};
  return documents.filter(document => ["weapon", "equipment", "consumable", "tool", "loot", "container"].includes(document.type))
    .map(document => [document, convertItem(document, options)]).filter(([, result]) => result.ok);
}

const byHand = items => items.filter(item => (item.type === "action") && item.flags.wildpath.conversion.notes.some(note => note.startsWith("not automated"))).length;
const totals = {items: 0, before: 0, found: 0, after: 0}, states = {}, readers = {}, shapes = new Map(), lines = [];
/** A clause's shape: its first words, numbers and proper detail left out. */
const shapeOf = text => text.toLowerCase().replace(/\d+(?:d\d+)?/g, "#").replace(/\b(?:while|when) (?:wearing|holding|attuned to)[^,.]{0,40}, /, "").split(/\s+/).slice(0, 8).join(" ");
for ( const source of sources ) {
  if ( !statSync(source, {throwIfNoEntry: false}) ) throw new Error(`No such file or folder: ${source}`);
  for ( const [document, result] of await read(source) ) {
    totals.items += 1;
    totals.before += byHand(result.items);
    const handled = new Set(result.items.filter(item => byHand([item])).map(item => item._id));
    const {items, clauses=[]} = readItemText(document, result);
    totals.found += new Set(clauses.map(clause => clause.actionId).filter(id => handled.has(id))).size;
    totals.after += byHand(items);
    for ( const clause of clauses ) {
      states[`${clause.kind} ${clause.state}`] = (states[`${clause.kind} ${clause.state}`] ?? 0) + 1;
      if ( clause.reader ) readers[clause.reader] = (readers[clause.reader] ?? 0) + 1;
      const said = `${document.name}${clause.property ? ` / ${clause.property}` : ""}: ${clause.text}`;
      if ( everyClause ) lines.push(`[${clause.kind} ${clause.state}] ${said}`);
      else if ( show && (clause.reader === show) ) lines.push(`${said}\n  => ${JSON.stringify(clause.pieces)}`);
      else if ( clause.state === "unread" ) {
        if ( clause.kind === unread ) lines.push(said);
        const shape = `${clause.kind}: ${shapeOf(clause.outcome ?? clause.text)}`;
        shapes.set(shape, (shapes.get(shape) ?? 0) + 1);
      }
    }
  }
}
if ( lines.length || show || unread || everyClause ) console.log(lines.slice(0, limit).join("\n"), `\n${lines.length} in all`);
else {
  console.log(`${totals.items} items; Actions by hand: ${totals.before} converted (${totals.found} with their words found), ${totals.after} after their text is read`);
  console.log("clauses:", states, "\nread by:", readers, "\ncommonest unread:");
  for ( const [shape, number] of [...shapes].sort((a, b) => b[1] - a[1]).slice(0, limit) ) console.log(String(number).padStart(5), shape);
}
