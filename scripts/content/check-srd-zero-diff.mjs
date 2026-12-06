import {execFileSync, spawnSync} from "node:child_process";
import {existsSync, readFileSync} from "node:fs";
import {fileURLToPath, pathToFileURL} from "node:url";

/**
 * Re-run the SRD conversion into this checkout and fail when its output differs from HEAD: the zero-diff check a
 * converter refactor (or a read slice that must change no SRD document) is judged by.
 *
 *   node scripts/content/check-srd-zero-diff.mjs <extracted-dir>
 *
 * - `<extracted-dir>` is the dnd5e JSON folder `convert-dnd5e-srd.mjs` takes.
 * - Compared with HEAD: every file under packs/_source, docs/content/srd-conversion.md,
 *   docs/content/srd-conversion-notes.json, and system.json's `flags.wildpath.contentStamp` only.
 * - Line endings are ignored (core.autocrlf leaves CRLF checkouts the converter rewrites as LF).
 * - The converted files stay in the worktree, so a failure can be read with `git diff`.
 */
export const CHECKED_PATHS = ["packs/_source", "docs/content/srd-conversion.md", "docs/content/srd-conversion-notes.json"];

const normalised = text => text.replace(/\r\n/g, "\n");
const stampOf = text => JSON.parse(text).flags?.wildpath?.contentStamp ?? null;

/**
 * The files whose converted content differs from HEAD's.
 * @param {{path: string, head: string|null, current: string|null}[]} entries Each file's text at HEAD and in the
 *   worktree (null where it does not exist: an added or a deleted file).
 * @returns {string[]} The differing paths; system.json is compared by its content stamp only.
 */
export function zeroDiffFailures(entries) {
  return entries.filter(({path, head, current}) => {
    if ( (head === null) || (current === null) ) return head !== current;
    if ( path === "system.json" ) return stampOf(head) !== stampOf(current);
    return normalised(head) !== normalised(current);
  }).map(({path}) => path);
}

function main(from) {
  if ( !from ) throw new Error("Usage: check-srd-zero-diff.mjs <extracted-dir>");
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const git = args => execFileSync("git", args, {cwd: root, encoding: "utf8", stdio: "pipe", maxBuffer: 256 * 1024 * 1024});
  const converted = spawnSync(process.execPath, ["scripts/content/convert-dnd5e-srd.mjs", from], {cwd: root, stdio: "inherit"});
  if ( converted.status !== 0 ) process.exit(converted.status ?? 1);
  // git status names every candidate (added, deleted, modified); a line-ending-only change is filtered out below.
  const listed = git(["status", "--porcelain", "-z", "--no-renames", "--untracked-files=all", "--", ...CHECKED_PATHS, "system.json"])
    .split("\0").filter(Boolean).map(line => line.slice(3));
  const entries = [...new Set(listed)].map(path => {
    let head = null;
    try { head = git(["show", `HEAD:${path}`]); } catch { /* not in HEAD: an added file */ }
    const file = `${root}/${path}`;
    return {path, head, current: existsSync(file) ? readFileSync(file, "utf8") : null};
  });
  const failures = zeroDiffFailures(entries);
  if ( !failures.length ) return console.log("SRD zero-diff: the conversion matches HEAD.");
  console.error(`SRD zero-diff: ${failures.length} file(s) differ from HEAD:\n${failures.map(path => `  ${path}`).join("\n")}`);
  process.exit(1);
}

if ( process.argv[1] && (import.meta.url === pathToFileURL(process.argv[1]).href) ) main(process.argv[2]);
