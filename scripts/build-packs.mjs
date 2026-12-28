import {readdirSync, readFileSync} from "node:fs";
import {compileDocuments} from "./content/packs.mjs";
import {withFolders} from "./content/pack-folders.mjs";

/**
 * Compile every packs/_source/<name> folder into the LevelDB pack Foundry reads at packs/<name>, its documents sorted into
 * folders (pack-folders.mjs). Only the JSON sources are versioned. Close the world first: a running world holds a lock on
 * every pack it loaded.
 */
const {packs} = JSON.parse(readFileSync("system.json", "utf8"));
const sources = Object.fromEntries(readdirSync("packs/_source").map(name => [name, {type: packs.find(pack => pack.name === name).type,
  documents: readdirSync(`packs/_source/${name}`).map(file => JSON.parse(readFileSync(`packs/_source/${name}/${file}`, "utf8")))}]));
for ( const [name, documents] of Object.entries(withFolders(sources)) ) await compileDocuments(documents, `packs/${name}`, {log: true});
