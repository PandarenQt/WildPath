import {cpSync, existsSync, mkdirSync, readFileSync, rmSync} from "node:fs";
import {dirname, join} from "node:path";
import {pathToFileURL} from "node:url";

/**
 * Copy what a player's Foundry needs into dist/wildpath: the release workflow zips that folder. It lists what goes in, so
 * a new development file is never shipped by accident. Build first (npm run build, npm run build:packs).
 *
 *   node scripts/build-release.mjs [tag]     With a tag, it must be v + system.json's version.
 */
export const RELEASE_PATHS = ["system.json", "wildpath.mjs", "module", "lang", "styles", "templates", "fonts", "packs", "docs/guide",
  "docs/content/srd-conversion.md", "README.md", "CHANGELOG.md", "LICENSE", "NOTICE"];

/** Whether a path under one of those ships: not the TypeScript sources, nor the packs' JSON sources. */
export const ships = path => !/\.m?ts$/u.test(path) && !/(^|[\\/])_source([\\/]|$)/u.test(path);

/** Every file system.json tells Foundry to load. */
export const manifestPaths = system => [...system.esmodules, ...system.styles, ...system.languages.map(entry => entry.path),
  ...system.packs.map(pack => pack.path), system.license, system.readme];

function main(tag) {
  const system = JSON.parse(readFileSync("system.json", "utf8"));
  if ( tag && (tag !== `v${system.version}`) ) throw new Error(`The tag ${tag} is not system.json's version, ${system.version}.`);
  if ( !system.download.endsWith(`/v${system.version}/system.zip`) ) throw new Error(`system.json's download is not version ${system.version}'s.`);
  const out = join("dist", "wildpath");
  rmSync("dist", {recursive: true, force: true});
  for ( const path of RELEASE_PATHS ) {
    mkdirSync(dirname(join(out, path)), {recursive: true});
    cpSync(path, join(out, path), {recursive: true, filter: ships});
  }
  // The compiled packs are not versioned: without build:packs a release would have none.
  const missing = manifestPaths(system).filter(path => !existsSync(join(out, path)));
  if ( missing.length ) throw new Error(`The release lacks ${missing.join(", ")}.`);
  console.log(`dist/wildpath holds version ${system.version}.`);
}

if ( process.argv[1] && (import.meta.url === pathToFileURL(process.argv[1]).href) ) main(process.argv[2]);
