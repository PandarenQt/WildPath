import {test} from "node:test";
import assert from "node:assert/strict";
import {readdirSync, readFileSync} from "node:fs";
import {manifestPaths, RELEASE_PATHS, ships} from "../scripts/build-release.mjs";

const system = JSON.parse(readFileSync("system.json", "utf8"));

test("a release holds every file system.json loads", () => {
  const shipped = path => RELEASE_PATHS.some(root => (path === root) || path.startsWith(`${root}/`)) && ships(path);
  assert.deepEqual(manifestPaths(system).filter(path => !shipped(path)), []);
});

test("a release leaves out the sources and the development files", () => {
  assert.equal(ships("module/helpers/click-attack.mjs"), true);
  assert.equal(ships("module/helpers/click-attack.mts"), false);
  assert.equal(ships("module/types/contracts.d.ts"), false);
  assert.equal(ships("packs\\_source\\actions\\a.json"), false);
  assert.equal(RELEASE_PATHS.some(path => /development|CLAUDE|DESIGN|PRODUCT|impeccable|evidence/u.test(path)), false);
});

test("no module of the system imports a file a release leaves out", () => {
  const shipped = path => RELEASE_PATHS.some(root => (path === root) || path.startsWith(`${root}/`)) && ships(path);
  const files = ["wildpath.mjs", ...readdirSync("module", {recursive: true}).map(file => `module/${file.replaceAll("\\", "/")}`)]
    .filter(file => file.endsWith(".mjs"));
  const left = files.flatMap(file => [...readFileSync(file, "utf8").matchAll(/(?:from|import)\s*\(?\s*"(\.[^"]+)"/gu)]
    .map(([, target]) => new URL(target, `file:///${file}`).pathname.slice(1))
    .filter(path => !shipped(path)).map(path => `${file}: ${path}`));
  assert.ok(files.length > 100);
  assert.deepEqual(left, []);
});

test("system.json's download is its own version's, and its manifest the latest release's", () => {
  assert.equal(system.download, `${system.url}/releases/download/v${system.version}/system.zip`);
  assert.equal(system.manifest, `${system.url}/releases/latest/download/system.json`);
});

test("a release says how to report a problem, and which of its parts are under another licence", () => {
  assert.equal(system.bugs, `${system.url}/issues`);
  assert.equal(system.changelog, `${system.url}/releases`);
  assert.ok(RELEASE_PATHS.includes("NOTICE"));
  const notice = readFileSync("NOTICE", "utf8");
  const licensed = system.packs.filter(pack => pack.flags?.wildpath?.license === "CC-BY-4.0");
  assert.equal(licensed.length, 4);
  for ( const pack of licensed ) assert.ok(notice.includes(pack.path), pack.path);
  for ( const text of [notice, readFileSync("docs/guide/01-overview.md", "utf8")] ) {
    assert.ok(text.includes("https://creativecommons.org/licenses/by/4.0/legalcode") && text.includes("https://www.dndbeyond.com/srd"));
    assert.match(text, /converted and adapted for Wild Path/u);
  }
});
