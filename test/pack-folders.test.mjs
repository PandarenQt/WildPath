import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {packDocuments} from "./fixtures/packed.mjs";
import {withFolders} from "../scripts/content/pack-folders.mjs";

const manifest = JSON.parse(readFileSync("system.json", "utf8"));
const NAMES = ["srd-items", "srd-classes", "srd-creatures", "srd-tables", "actions"];
const given = Object.fromEntries(NAMES.map(name => [name, {type: manifest.packs.find(pack => pack.name === name).type, documents: packDocuments(name)}]));
const before = JSON.stringify(given["srd-classes"].documents[0]);
const built = withFolders(given);
const isFolder = document => document._key.startsWith("!folders!");

/** A document's folder path in `pack`, by its id. */
function pathOf(pack, id) {
  const all = new Map(built[pack].map(document => [document._id, document]));
  const path = [];
  for ( let folder = all.get(all.get(id).folder); folder; folder = all.get(folder.folder) ) path.unshift(folder.name);
  return path.join("/");
}
const idOf = (pack, name, type) => given[pack].documents.find(document => (document.name === name) && (!type || (document.type === type)))._id;

test("every document keeps its id and content, and gets a folder its own pack has", () => {
  for ( const name of NAMES ) {
    const folders = built[name].filter(isFolder);
    const ids = new Set(built[name].map(document => document._id));
    assert.equal(ids.size, built[name].length, "unique ids, the folders' among them");
    const content = documents => documents.map(({folder: _folder, ...document}) => document);
    assert.deepEqual(content(built[name].filter(document => !isFolder(document))), content(given[name].documents));
    for ( const folder of folders ) {
      assert.match(folder._id, /^[a-zA-Z0-9]{16}$/);
      assert.equal(folder.type, given[name].type);
    }
    assert.ok(built[name].every(document => (document.folder === null) || folders.some(folder => folder._id === document.folder)), name);
  }
  assert.equal(JSON.stringify(given["srd-classes"].documents[0]), before, "the sources are not changed");
});

test("a rebuild makes the same folders, also when a document is new or gone", () => {
  const ids = result => result["srd-creatures"].filter(isFolder).map(folder => folder._id).sort();
  const fewer = withFolders({...given, "srd-creatures": {type: "Actor", documents: given["srd-creatures"].documents.slice(1)}});
  assert.deepEqual(ids(fewer), ids(built));
});

test("documents lie where a GM looks for them", () => {
  const where = (name, type) => pathOf("srd-items", idOf("srd-items", name, type));
  assert.equal(where("Fireball"), "Spells/Level 3");
  assert.equal(where("Call Lightning (Again)"), "Spells/Level 3", "a later part has its spell's level");
  assert.equal(where("Fire Bolt"), "Spells/Cantrips");
  assert.equal(where("Sneak Attack"), "Class Features/Rogue");
  assert.equal(where("Improved Critical"), "Class Features/Fighter", "a subclass's under its class");
  assert.equal(where("Alert"), "Feats/Origin");
  assert.equal(where("Longsword"), "Weapons");
  assert.equal(where("Chain Mail"), "Armor");
  assert.equal(where("Bag of Holding"), "Magic Items/Uncommon");
  assert.equal(pathOf("srd-classes", idOf("srd-classes", "Fighter")), "Classes");
  assert.equal(pathOf("srd-classes", idOf("srd-classes", "Champion")), "Subclasses");
  assert.equal(pathOf("srd-creatures", idOf("srd-creatures", "Goblin Warrior")), "Fey");
  assert.equal(pathOf("srd-creatures", idOf("srd-creatures", "Airship")), "Vehicles");
  assert.equal(built["srd-tables"].some(isFolder), false, "tables stay in one list");
});

test("the item is told from the Action it brings, and only one copy of an object is in its kind's folder", () => {
  assert.equal(pathOf("srd-items", idOf("srd-items", "Adamantine Armor", "gear")), "Magic Items/Uncommon");
  assert.equal(pathOf("srd-items", idOf("srd-items", "Adamantine Armor", "action")), "Actions Items Bring");
  const paths = name => given["srd-items"].documents.filter(document => document.name === name).map(document => pathOf("srd-items", document._id));
  assert.deepEqual(paths("Bedroll").sort(), ["Adventuring Gear", "Duplicates", "Duplicates"]);
  assert.equal(paths("Tinderbox").filter(path => path === "Adventuring Gear").length, 1);
  assert.equal(new Set(paths("Epic Boon")).has("Duplicates"), false, "features of the same name differ");
});

test("the packs of system.json lie in one compendium folder", () => {
  assert.deepEqual([...manifest.packFolders[0].packs].sort(), manifest.packs.map(pack => pack.name).sort());
});
