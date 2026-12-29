import {mkdirSync, writeFileSync} from "node:fs";
import {basename, join, resolve} from "node:path";
import {realGapNotes} from "../../module/helpers/conversion-notes.mjs";
import {flagsOf} from "./authored-flags.mjs";
import {applyEntry, textHash, textOf, unnamed} from "./authored.mjs";
import {insideRepository} from "./local-module.mjs";
import {convertModule} from "./module-conversion.mjs";

/**
 * What is left to author (authored.mjs) of a dnd5e module's items: for each distinct item text with something still by hand,
 * its text and what the conversion made of it.
 *
 *   node scripts/content/authored-work.mjs <module id>=<short name> ... --out <folder> [--data <Foundry Data folder>] [--srd <extracted dnd5e packs>] [--batch <n>]
 *
 * For each module it writes, outside this repository as they hold the book's texts: `<name>.json` (`{module, entries}`), the same in
 * batches of about `--batch` (45) entries, `<name>-<nn>.json`, and `<name>-items.json`, the converted items that
 * authored-check.mjs reads. The module itself is only copied and read.
 */
const PHYSICAL = new Set(["weapon", "equipment", "consumable", "tool", "loot", "container"]);
const notesOf = item => item.flags?.wildpath?.conversion?.notes ?? [];

/** A definition without what says nothing: its versions, images and names, and defaults. A rule's `actions: {}` says "every Action". */
function compact(value) {
  if ( Array.isArray(value) ) return value.map(compact);
  if ( !value || (typeof value !== "object") ) return value;
  const kept = Object.entries(value).filter(([key, entry]) => !["schemaVersion", "img"].includes(key) && (entry !== null) && !(Array.isArray(entry) && !entry.length)
    && !((key !== "actions") && (typeof entry === "object") && !Array.isArray(entry) && !Object.keys(entry).length)).map(([key, entry]) => [key, compact(entry)]);
  return Object.fromEntries(kept);
}

/** An item's converted state as its author needs it, its own name left out so that a weapon's kinds are alike. */
export function convertedState(document, {items}) {
  const gear = items.find(item => item.type !== "action");
  const pools = new Map(items.flatMap(item => item.system.ruleElements ?? []).filter(rule => rule.type === "GrantResource").map(rule => [rule.data.resourceId, rule.data]));
  const rulesOf = item => (item?.system.ruleElements ?? []).filter(rule => rule.type !== "GrantResource");
  const actions = items.filter(item => item.type === "action");
  // As an entry names it: "<name> #2" where two share a name (authored.mjs).
  const nameOf = item => { const same = actions.filter(own => own.name === item.name); return (same.length > 1) ? `${item.name} #${same.indexOf(item) + 1}` : item.name; };
  const state = {gear: gear ? {rules: rulesOf(gear), flags: flagsOf(gear), notes: notesOf(gear)} : null, pools: [...pools.values()],
    actions: actions.map(item => {
      const {id, label, costs, ...definition} = item.system.definition;
      return {name: nameOf(item), id, costs: costs?.allOf ?? costs, definition, rules: rulesOf(item), flags: flagsOf(item), notes: notesOf(item)};
    })};
  return unnamed({actions: [], ...compact(state)}, document.name);
}

/** Whether something of an item is still by hand: a note of a real gap, or words its readers left. */
const hasGaps = result => realGapNotes([...(result.notes ?? []), ...result.items.flatMap(notesOf)]).length > 0 || (result.clauses ?? []).some(clause => clause.state === "unread");

/** The work list of one module's conversion: `{entries, dump, counts}`. */
export function workOf(converted) {
  const counts = {converted: converted.length, features: 0, items: 0, byHand: 0, entries: 0, actionsByHand: 0};
  const texts = new Map(), dump = [];
  for ( const [document, result] of converted ) {
    if ( document.type === "feat" ) counts.features += 1;
    if ( !PHYSICAL.has(document.type) || !result.items?.length ) continue;
    counts.items += 1;
    const {_id, name, type, system: {quantity, weight, attunement, armor, type: kind, price, rarity, unidentified}} = document;
    const hash = textHash(document);
    dump.push({document: {_id, name, type, textHash: hash, system: {quantity, weight, attunement, armor, type: kind, price, rarity, unidentified}}, items: result.items, notes: result.notes ?? []});
    if ( !hasGaps(result) ) continue;
    counts.byHand += 1;
    counts.actionsByHand += result.items.filter(item => (item.type === "action") && notesOf(item).some(note => note.startsWith("not automated"))).length;
    if ( !texts.has(hash) ) texts.set(hash, []);
    texts.get(hash).push([document, result]);
  }
  const entries = [...texts].map(([hash, group]) => {
    const states = group.map(([document, result]) => convertedState(document, result));
    const [first, ...others] = states;
    // An Action only some of its items have can't be patched by the one entry they share.
    const everywhere = name => states.every(state => state.actions.some(action => action.name === name));
    const some = [...new Set(states.flatMap(state => state.actions.map(action => action.name)))].filter(name => !everywhere(name));
    const same = others.every(state => JSON.stringify(state) === JSON.stringify(first));
    return {ids: group.map(([document]) => document._id), names: group.map(([document]) => document.name), textHash: hash, text: textOf(group[0][0]),
      converted: {...first, actions: first.actions.filter(action => everywhere(action.name)), ...(some.length ? {onlySomeHave: some} : {}), ...(same ? {} : {differs: "its kinds convert a little differently; this is the first's"})}};
  });
  counts.entries = entries.length;
  return {entries, dump, counts};
}

/** The list as JSON with each part of an entry on a line of its own, and each of its Actions: agents read it by the line. */
export function workText(module, entries) {
  const object = (value, indent, inner=JSON.stringify) => `{\n${Object.entries(value).map(([key, entry]) => `${indent}${JSON.stringify(key)}: ${inner(entry, key)}`).join(",\n")}}`;
  const actions = list => (list.length ? `[\n${list.map(action => `    ${JSON.stringify(action)}`).join(",\n")}]` : "[]");
  const entryText = entry => object(entry, " ", (value, key) => ((key === "converted") ? object(value, "  ", (part, name) => ((name === "actions") ? actions(part) : JSON.stringify(part))) : JSON.stringify(value)));
  return `{"module": ${JSON.stringify(module)}, "entries": [\n${entries.map(entryText).join(",\n")}\n]}\n`;
}

/** Entries that could not be applied to all their ids: each of their Actions is patched by the name the list gives. */
export function unmatched(entries, converted) {
  const results = new Map(converted.map(([document, result]) => [document._id, [document, result]]));
  return entries.flatMap(entry => entry.ids.flatMap(id => {
    const patch = {ids: entry.ids, actions: Object.fromEntries(entry.converted.actions.map(action => [action.name, {}])), byHand: ["everything"]};
    const {ok, problems} = applyEntry(...results.get(id), patch);
    return ok ? [] : [`${entry.names[0]} [${id}]: ${problems.join("; ")}`];
  }));
}

if ( process.argv[1] && (basename(process.argv[1]) === "authored-work.mjs") ) {
  const args = process.argv.slice(2);
  const option = name => (args.includes(name) ? args.splice(args.indexOf(name), 2)[1] : null);
  const out = option("--out"), srd = option("--srd"), size = Number(option("--batch") ?? 45);
  const data = resolve(option("--data") ?? join(process.env.LOCALAPPDATA ?? "", "FoundryVTT", "Data"));
  if ( !out || !args.length ) throw new Error("Usage: authored-work.mjs <module id>=<short name> ... --out <folder> [--data <Foundry Data folder>] [--srd <extracted dnd5e packs>] [--batch <n>]");
  if ( insideRepository(out) ) throw new Error(`Refusing to write ${out}: it is inside this repository.`);
  mkdirSync(out, {recursive: true});
  for ( const [module, name=module] of args.map(arg => arg.split("=")) ) {
    const {converted} = await convertModule(module, {data, srd});
    const {entries, dump, counts} = workOf(converted);
    const write = (file, list) => writeFileSync(join(out, file), workText(module, list));
    writeFileSync(join(out, `${name}-items.json`), JSON.stringify({module, items: dump}));
    write(`${name}.json`, entries);
    const batches = Math.max(1, Math.round(entries.length / size));
    for ( let at = 0; at < batches; at++ ) {
      write(`${name}-${String(at + 1).padStart(2, "0")}.json`, entries.slice(Math.floor((at * entries.length) / batches), Math.floor(((at + 1) * entries.length) / batches)));
    }
    const wrong = unmatched(entries, converted);
    console.log(`${name}: ${JSON.stringify(counts)}, ${batches} batches; ${wrong.length} entries' Actions don't match`);
    for ( const line of wrong ) console.log(`  ${line}`);
  }
}
