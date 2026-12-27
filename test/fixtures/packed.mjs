import {readFileSync, readdirSync} from "node:fs";

/** The first document of a pack's source folder whose file name starts with `prefix`. */
export function packed(folder, prefix) {
  const file = readdirSync(`packs/_source/${folder}`).find(name => name.startsWith(prefix));
  if ( !file ) throw new Error(`packs/_source/${folder} has no file starting with ${prefix}`);
  return JSON.parse(readFileSync(`packs/_source/${folder}/${file}`, "utf8"));
}
export const srdItem = prefix => packed("srd-items", prefix);
