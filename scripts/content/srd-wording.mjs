/**
 * The SRD 5.2.1's own wording, where dnd5e's compendiums carry a book's: names the SRD leaves out, a species' lore, and
 * references to books and chapters. Compared sentence by sentence with the published document (2026-12-31).
 */

/** Documents dnd5e marks as SRD 5.2 that the document does not have, by dnd5e id: the spell Arcane Vigor. */
export const NOT_IN_SRD = new Set(["phbsplArcaneVigo"]);

const WORDING = [
  [/(undo the multiverse itself), [^.]*?(your wish fails)/gu, "$1, $2"],
  [/a demon lord such as [^.]*?(that is especially mighty)/gu, "a demon lord, an archdevil, or another fiend $1"],
  [/(<h3 data-anchor="\w+">\w+<\/h3>)<p>(?:(?!<\/p>).)*<\/p>(<table><caption>\w+ Legacy Traits)/gu, "$1$2"],
  [/(Skeleton, )\w+ Tadpole, (Sphinx of Wonder)/gu, "$1$2"],
  [/<em>\w+['’]s (Acid Arrow)/gu, "<em>$1"],
  [/(subjected to )\w+(['’]s Sting)/gu, "$1Spider$2"],
  // Advice about dnd5e's own sheet.
  [/<section class="fvtt advice"[^>]*>.*?<\/section>/gsu, ""],
  [/ \(change the Grouping mode to "School" for easier selection\)/gu, ""],
  [/you may look in the <em>Monster Manual<\/em> or elsewhere/gu, "you may look in other sources"],
  [/(?:\bthe )?(?:<em>Monster Manual<\/em>|\bMonster Manual\b)/gu, "\"Monsters\""],
  [/\bappendix B\b/gu, "\"Monsters\""],
  [/\bchapter 2\b/gu, "\"Character Creation\""],
  [/\bchapter 5\b/gu, "\"Feats\""],
  [/\bchapter 6\b/gu, "\"Equipment\""],
  [/\bchapter 7\b/gu, "\"Spells\""],
  [/\bDungeon Master\b/gu, "Game Master"],
  [/\bDM(s?)\b/gu, "GM$1"]
];

/** A converted document with the SRD's wording in every text it holds. */
export function srdWording(value) {
  if ( typeof value === "string" ) return value.includes(" ") ? WORDING.reduce((text, [from, to]) => text.replace(from, to), value) : value;
  if ( Array.isArray(value) ) return value.map(srdWording);
  return (value && (typeof value === "object")) ? Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, srdWording(entry)])) : value;
}
