import {readFileSync, readdirSync} from "node:fs";

const folders = new Map();
/** The file names of a pack's source folder. */
export function packFiles(folder) {
  if ( !folders.has(folder) ) folders.set(folder, readdirSync(`packs/_source/${folder}`));
  return folders.get(folder);
}
/** The first document of a pack's source folder whose file name starts with `prefix`, read anew each time. */
export function packed(folder, prefix) {
  const file = packFiles(folder).find(name => name.startsWith(prefix));
  if ( !file ) throw new Error(`packs/_source/${folder} has no file starting with ${prefix}`);
  return JSON.parse(readFileSync(`packs/_source/${folder}/${file}`, "utf8"));
}
export const srdItem = prefix => packed("srd-items", prefix);
/** Every document of a pack. */
export const packDocuments = folder => packFiles(folder).map(file => packed(folder, file));
