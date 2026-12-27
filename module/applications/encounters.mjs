import {encounterDifficulty, experienceOf, levelForXp, xpForThreat} from "../helpers/encounters.mjs";
import {isKnockedOut} from "../helpers/death-saves.mjs";
import {partyMembers} from "./party-rest.mjs";

/**
 * Encounters in play (2026-10-22, helpers/encounters.mjs), for the GM:
 * - the combat tracker names the running combat's difficulty: its hostile creatures' XP against its player characters'
 *   budgets (2024 Low, Moderate, High);
 * - when a combat ends, with the `advancement` setting at XP, the GM is asked to award the XP of the hostile creatures
 *   it defeated, split among its player characters, and told who may level up. A defeated foe whose Token is deleted before
 *   that leaves its XP on the combat (`flags.wildpath.fallen`, by Token id).
 */

const localize = key => globalThis.game?.i18n?.localize?.(key) ?? key;
const hostile = combatant => (Number(combatant.token?.disposition) < 0) && (combatant.actor?.type === "npc");
const down = combatant => combatant.defeated || combatant.actor?.statuses?.has?.("dead") || isKnockedOut(combatant.actor);
const isActiveGM = game => Boolean(game?.user?.isGM) && (!game.users?.activeGM || (game.users.activeGM.id === game.user.id));
const party = combat => partyMembers([...(combat?.combatants ?? [])].map(combatant => combatant.actor));

/** A combat's difficulty for its party: `{xp, budgets, difficulty}`, or null without both sides. */
export function combatDifficulty(combat) {
  const foes = [...(combat?.combatants ?? [])].filter(hostile);
  const members = party(combat);
  if ( !foes.length || !members.length ) return null;
  return encounterDifficulty({levels: members.map(actor => actor.system?.details?.level ?? 1),
    threats: foes.map(combatant => combatant.actor.system?.details?.threat ?? 0)});
}

/** The XP a combat's defeated foes give (dead, or knocked out), and each party member's share. */
export function combatAward(combat) {
  const members = party(combat);
  const combatants = [...(combat?.combatants ?? [])];
  // Not one back in the fight (its deletion undone): it counts as it is now. Foundry 14.369 leaves the Combatant of a
  // deleted Token in a combat tied to a Scene, so only one with a Token is back.
  const fallen = Object.entries(combat?.flags?.wildpath?.fallen ?? {}).filter(([id]) => !combatants.some(combatant => combatant.token && (combatant.tokenId === id)));
  const xp = combatants.filter(combatant => hostile(combatant) && down(combatant))
    .reduce((total, combatant) => total + xpForThreat(combatant.actor.system?.details?.threat), 0)
    + fallen.reduce((total, [, value]) => total + (Number(value) || 0), 0);
  return {xp, members, each: members.length ? Math.floor(xp / members.length) : 0};
}

/**
 * Keep the XP of a defeated foe whose Token is deleted (`deleteToken`), as Foundry then deletes its Combatant. One key per
 * Token, so several deleted at once each count. Not a Token replaced on another Scene, nor a summoned creature, whose Token
 * is deleted as its spell ends.
 */
export async function recordFallen(token, options, game=globalThis.game) {
  if ( !isActiveGM(game) || options?.replacements?.[token.id] || (token.actor?.system?.companion?.kind === "summon") ) return;
  for ( const combat of game.combats ?? [] ) {
    const found = [...combat.combatants].find(combatant => (combatant.tokenId === token.id) && (combatant.sceneId === token.parent?.id));
    // Its Combatant no longer finds the Token.
    const foe = found && {token, actor: token.actor, defeated: found.defeated};
    if ( foe && hostile(foe) && down(foe) ) {
      await combat.update({[`flags.wildpath.fallen.${token.id}`]: xpForThreat(token.actor.system?.details?.threat)});
    }
  }
}

export async function offerAward(combat) {
  const game = globalThis.game;
  if ( !isActiveGM(game) ) return;
  if ( game.settings.get("wildpath", "advancement") !== "xp" ) return;
  const {xp, members, each} = combatAward(combat);
  if ( !xp || !each ) return;
  const award = await globalThis.foundry?.applications?.api?.DialogV2?.confirm?.({classes: ["wildpath", "themed", "theme-light"], 
    window: {title: localize("WILDPATH.ENCOUNTER.Award")},
    content: `<p>${game.i18n.format("WILDPATH.ENCOUNTER.AwardHint", {xp, each, names: members.map(actor => actor.name).join(", ")})}</p>`});
  if ( !award ) return;
  const ready = [];
  for ( const actor of members ) {
    const total = experienceOf(actor) + each;
    await actor.update({"system.details.xp": total});
    if ( levelForXp(total) > (Number(actor.system?.details?.level) || 1) ) ready.push(actor.name);
  }
  await globalThis.ChatMessage?.create?.({content: game.i18n.format("WILDPATH.ENCOUNTER.Awarded", {each, names: members.map(actor => actor.name)
    .join(", ")}) + (ready.length ? ` ${game.i18n.format("WILDPATH.ENCOUNTER.LevelUp", {names: ready.join(", ")})}` : "")});
}

/** Its difficulty atop the combat tracker, for the GM. */
function showDifficulty(app, element) {
  const game = globalThis.game;
  const root = element instanceof HTMLElement ? element : element?.[0];
  if ( !game?.user?.isGM || !root ) return;
  root.querySelector(".wildpath-encounter")?.remove();
  const difficulty = combatDifficulty(app.viewed ?? game.combat);
  if ( !difficulty ) return;
  const line = globalThis.document.createElement("div");
  line.className = "wildpath-encounter";
  line.textContent = game.i18n.format("WILDPATH.ENCOUNTER.Difficulty", {difficulty: localize(`WILDPATH.ENCOUNTER.${difficulty.difficulty}`),
    xp: difficulty.xp, low: difficulty.budgets.low, moderate: difficulty.budgets.moderate, high: difficulty.budgets.high});
  (root.querySelector(".combat-tracker-header, header") ?? root).append(line);
}

export function registerEncounters() {
  globalThis.Hooks?.on?.("renderCombatTracker", showDifficulty);
  globalThis.Hooks?.on?.("deleteToken", (token, options) => void recordFallen(token, options));
  globalThis.Hooks?.on?.("deleteCombat", combat => void offerAward(combat));
}
