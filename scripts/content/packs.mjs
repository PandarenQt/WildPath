import {existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {compilePack} from "@foundryvtt/foundryvtt-cli";

// Foundry's own icon for each of dnd5e's, by its file or folder name; a condition's is the one config.mjs gives it.
const CORE_ICONS = {
  strength: "icons/svg/combat.svg", dexterity: "icons/svg/wingfoot.svg", constitution: "icons/svg/heal.svg",
  intelligence: "icons/svg/book.svg", wisdom: "icons/svg/eye.svg", charisma: "icons/svg/sound.svg",
  acid: "icons/svg/acid.svg", bludgeoning: "icons/svg/falling.svg", cold: "icons/svg/frozen.svg", fire: "icons/svg/fire.svg",
  force: "icons/svg/explosion.svg", lightning: "icons/svg/lightning.svg", necrotic: "icons/svg/skull.svg", piercing: "icons/svg/target.svg",
  poison: "icons/svg/poison.svg", psychic: "icons/svg/daze.svg", radiant: "icons/svg/sun.svg", slashing: "icons/svg/sword.svg",
  thunder: "icons/svg/sound.svg",
  blinded: "icons/svg/blind.svg", burning: "icons/svg/fire.svg", burrowing: "icons/svg/burrow.svg", charmed: "icons/svg/angel.svg",
  cursed: "icons/svg/hazard.svg", dead: "icons/svg/skull.svg", deafened: "icons/svg/deaf.svg", ethereal: "icons/svg/portal.svg",
  frightened: "icons/svg/terror.svg", grappled: "icons/svg/anchor.svg", "heavily-encumbered": "icons/svg/downgrade.svg",
  hiding: "icons/svg/cowled.svg", incapacitated: "icons/svg/sleep.svg", invisible: "icons/svg/invisible.svg", marked: "icons/svg/target.svg",
  paralyzed: "icons/svg/paralysis.svg", petrified: "icons/svg/statue.svg", poisoned: "icons/svg/poison.svg", prone: "icons/svg/falling.svg",
  restrained: "icons/svg/net.svg", stunned: "icons/svg/daze.svg", unconscious: "icons/svg/unconscious.svg",
  attack: "icons/svg/sword.svg", cast: "icons/svg/aura.svg", check: "icons/svg/d20.svg", damage: "icons/svg/explosion.svg", heal: "icons/svg/heal.svg",
  save: "icons/svg/shield.svg", summon: "icons/svg/portal.svg", "break-concentration": "icons/svg/cancel.svg", concentrating: "icons/svg/aura.svg",
  "trait-damage-resistances": "icons/svg/shield.svg", "trait-damage-immunities": "icons/svg/holy-shield.svg", "trait-saves": "icons/svg/shield.svg",
  feature: "icons/svg/book.svg", monster: "icons/svg/mystery-man.svg", "spell-tiers": "icons/svg/upgrade.svg", classes: "icons/svg/book.svg", species: "icons/svg/book.svg"
};

/**
 * Text with every icon of the dnd5e system replaced by one of Foundry's own, as a world without dnd5e has none of them. Its two
 * token pictures (systems/dnd5e/tokens) are left for `kept` to drop: a creature then shows its own portrait.
 */
export const coreIcons = text => text.replace(/systems\/dnd5e\/icons\/[^"'\\<>()]+?\.(?:svg|webp|png|jpe?g)/giu, path => {
  const [name, ...folders] = path.replace(/\.\w+$/u, "").split("/").reverse();
  return CORE_ICONS[[name, ...folders].find(part => Object.hasOwn(CORE_ICONS, part))] ?? "icons/svg/d20-black.svg";
});

/** The Documents of one pack extracted with the Foundry CLI (`extractPack`), RollTables and JournalEntries too; none when the folder is missing. */
export function readPack(root, pack) {
  try {
    return readdirSync(join(root, pack)).filter(file => file.endsWith(".json"))
      .map(file => JSON.parse(coreIcons(readFileSync(join(root, pack, file), "utf8")))).filter(document => document.name && (document.type || Array.isArray(document.results) || Array.isArray(document.pages)));
  } catch (error) {
    // Only a missing folder is no pack; anything else (a broken file, no access) must not read as an empty pack.
    if ( error?.code === "ENOENT" ) return [];
    throw error;
  }
}

/** Compile documents (their folders too: pack-folders.mjs) into the LevelDB pack at `target`. The CLI reads them from files. */
export async function compileDocuments(documents, target, options={}) {
  const work = mkdtempSync(join(tmpdir(), "wildpath-pack-"));
  try {
    documents.forEach((document, index) => writeFileSync(join(work, `${index}.json`), JSON.stringify(document)));
    await compilePack(work, target, options);
  } finally {
    rmSync(work, {recursive: true, force: true});
  }
}

/** Every converted book installed in a Foundry Data folder: each `modules/wildpath-*` package, `name` for a table column. */
export function bookPackages(data) {
  const modules = join(data, "modules");
  if ( !existsSync(modules) ) return [];
  return readdirSync(modules).filter(id => id.startsWith("wildpath-") && existsSync(join(modules, id, "module.json"))).sort()
    .map(id => ({id, name: id.replace(/^wildpath-(dnd-)?/, ""), root: join(modules, id)}));
}
