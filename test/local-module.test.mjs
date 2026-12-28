import {test} from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from "node:fs";
import {extractPack} from "@foundryvtt/foundryvtt-cli";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {insideRepository, writeLocalModule} from "../scripts/content/local-module.mjs";
import {basename, dirname, sep} from "node:path";
import {fileURLToPath} from "node:url";

test("a local module is written outside the repository, swapped in on a rebuild, and not at all with an invalid Action", async () => {
  const root = mkdtempSync(join(tmpdir(), "wildpath-local-"));
  try {
    const target = join(root, "wildpath-test-book");
    const feat = {_id: "testfeat00000001", _key: "!items!testfeat00000001", name: "Test Feat", type: "feature", system: {active: true, ruleElements: []},
      flags: {wildpath: {source: {system: "wildpath-paper"}}}};
    const write = items => writeLocalModule({target, id: "wildpath-test-book", title: "Test", description: "", packs: [["items", "Item", items, "Items"]]});
    await write([feat]);
    await write([feat]);
    assert.equal(JSON.parse(readFileSync(join(target, "module.json"), "utf8")).id, "wildpath-test-book");
    assert.deepEqual([existsSync(`${target}.old`), existsSync(`${target}.new`)], [false, false], "nothing left beside it");
    const broken = {_id: "testaction000001", _key: "!items!testaction000001", name: "Broken", type: "action", system: {definition: {schemaVersion: 1}}};
    await assert.rejects(write([feat, broken]), /Invalid Actions: Broken/);
    assert.ok(existsSync(join(target, "module.json")), "the old package stays");
    await assert.rejects(writeLocalModule({target: join(process.cwd(), "tmp-module"), id: "x", title: "x", description: "", packs: []}), /inside this repository/);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

const repository = join(dirname(fileURLToPath(import.meta.url)), "..");

test("a paper book takes a creature as Foundry exports it, its Items and their effects with it", async () => {
  const data = mkdtempSync(join(tmpdir(), "wildpath-paper-"));
  try {
    const book = join(data, "wildpath-sources", "my-book");
    mkdirSync(join(book, "creatures"), {recursive: true});
    writeFileSync(join(book, "book.json"), JSON.stringify({title: "My Book"}));
    // Export Data: no id or `_key` of its own, and no `_key` on what is in it.
    writeFileSync(join(book, "creatures", "wolf.json"), JSON.stringify({name: "Wolf", type: "npc", system: {}, effects: [],
      items: [{_id: "bite000000000001", name: "Bite", type: "feature", system: {}, effects: [{name: "Venom"}]}]}));
    execFileSync(process.execPath, [join(repository, "scripts", "content", "build-local-module.mjs"), "my-book", "--data", data], {stdio: "pipe"});
    await extractPack(join(data, "modules", "wildpath-my-book", "packs", "creatures"), join(data, "out"), {log: false});
    const written = readdirSync(join(data, "out")).map(file => JSON.parse(readFileSync(join(data, "out", file), "utf8")));
    const wolf = written.find(document => document.type === "npc");
    assert.equal(written.find(document => document._id === wolf.folder)?.type, "Actor", "it lies in a folder of its pack");
    assert.deepEqual([wolf.name, wolf.items[0].name, wolf.items[0].effects[0].name], ["Wolf", "Bite", "Venom"]);
  } finally {
    rmSync(data, {recursive: true, force: true});
  }
});

test("a local book package is never written inside this repository, however the path is given", () => {
  assert.equal(insideRepository(join(repository, "modules", "wildpath-dnd-players-handbook")), true);
  assert.equal(insideRepository([repository, "..", "Other", "..", `${basename(repository)}-x`, "..", basename(repository), "x"].join(sep)), true, "through a sibling folder"); // a raw string: join() would collapse the ".." before the helper sees them
  assert.equal(insideRepository(repository), true);
  assert.equal(insideRepository(join(tmpdir(), "FoundryVTT", "Data", "modules", "wildpath-x")), false);
  assert.equal(insideRepository(`${repository}-other`), false, "a folder whose name only starts the same");
});
