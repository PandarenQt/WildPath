import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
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

test("system.json's download is its own version's, and its manifest the latest release's", () => {
  assert.equal(system.download, `${system.url}/releases/download/v${system.version}/system.zip`);
  assert.equal(system.manifest, `${system.url}/releases/latest/download/system.json`);
});
