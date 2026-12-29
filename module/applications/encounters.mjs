import {encounterDifficulty, experienceOf, levelForXp, xpForThreat} from "../helpers/encounters.mjs";
import {isKnockedOut} from "../helpers/death-saves.mjs";
import {partyMembers} from "./party-rest.mjs";
import {writeInOrder} from "../helpers/crafting.mjs";
import {format, gmTool, localize} from "./gm-tool.mjs";
import {cardButton} from "./card-button.mjs";

/**
 * Encounters in play (2026-10-22, helpers/encounters.mjs), for the GM:
 * - the combat tracker names the running combat's difficulty: its hostile creatures' XP against its player characters'
 *   budgets (2024 Low, Moderate, High);
 * - with the `advancement` setting at XP, Award Experience among the Token controls splits an amount among the characters
 *   ticked and tells who may level up. When a combat ends, a card to the GMs offers it filled in with the XP of the hostile
 *   creatures it defeated and its player characters. A defeated foe whose Token is deleted before that leaves its XP on the
 *   combat (`flags.wildpath.fallen`, by Token id).
 */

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
  // Not one back in the fight (its deletion undone): it counts as it is now. The Combatant of a deleted Token goes a moment
  // after it (removeDeleted), so only one with a Token is back.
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

/**
 * A deleted Token's Combatant leaves the turn order with it, or follows it to another Scene (`replacements`: its new uuid).
 * Foundry 14.369 only does this in a combat tied to no Scene (its `Combat._onDeleteTokens` compares the combat's Scene with
 * an id), so a deleted creature kept taking turns, and one sent to another Scene had no Token in the fight.
 * shortcut: works around that comparison; remove once Foundry does it, or both will try.
 */
export async function removeDeleted(token, options, game=globalThis.game) {
  if ( !isActiveGM(game) ) return;
  const [, sceneId, , tokenId] = options?.replacements?.[token.id]?.split(".") ?? [];
  for ( const combat of game.combats ?? [] ) {
    if ( !combat.scene ) continue;
    const ids = [...combat.combatants].filter(combatant => (combatant.tokenId === token.id) && (combatant.sceneId === token.parent?.id))
      .map(combatant => combatant.id);
    if ( !ids.length ) continue;
    if ( tokenId ) await combat.updateEmbeddedDocuments("Combatant", ids.map(_id => ({_id, sceneId, tokenId})));
    else await combat.deleteEmbeddedDocuments("Combatant", ids);
  }
}

/**
 * A combat's end leaves its award as a card to the GMs (`flags.wildpath.xpAward`: its XP and its party's uuids), whose
 * button opens the form (`askAndAward`): closed, or the page reloaded, it can still be given later.
 */
export async function offerAward(combat) {
  const game = globalThis.game;
  if ( !isActiveGM(game) || !countsXp(game) ) return;
  const {xp, members, each} = combatAward(combat);
  if ( !xp || !each ) return;
  await globalThis.ChatMessage.create({content: `<p>${globalThis.foundry.utils.escapeHTML(format("WILDPATH.ENCOUNTER.AwardHint",
    {xp, each, names: members.map(actor => actor.name).join(", ")}))}</p>`,
  whisper: globalThis.ChatMessage.getWhisperRecipients("GM").map(user => user.id),
  flags: {wildpath: {xpAward: {xp, members: members.map(actor => actor.uuid), given: false}}}});
}

const countsXp = game => game.settings.get("wildpath", "advancement") === "xp";

/** Give each of `actors` an even share of `xp`, all or none; null when there is too little for 1 each. `claim` runs first. */
export async function awardXp(xp, actors, {claim=null}={}) {
  const each = actors.length ? Math.floor(Math.max(Number(xp) || 0, 0) / actors.length) : 0;
  if ( !each ) return null;
  const totals = actors.map(actor => experienceOf(actor) + each);
  await writeInOrder([...(claim ? [claim] : []), ...actors.map((actor, index) => [actor, {"system.details.xp": totals[index]}])]);
  return {each, ready: actors.filter((actor, index) => levelForXp(totals[index]) > (Number(actor.system?.details?.level) || 1))};
}

/**
 * Ask the GM how much XP to award and to whom, give it, and say so in the chat. `card`: a combat's award (offerAward), which
 * fills the form in and is marked as given before anyone's XP is written, so it is never given twice.
 */
export async function askAndAward({card=null, game=globalThis.game, ChatMessage=globalThis.ChatMessage, ui=globalThis.ui}={}) {
  const {applications: {api: {DialogV2}}, utils: {escapeHTML}} = globalThis.foundry;
  if ( !countsXp(game) ) return void ui.notifications.warn(localize("WILDPATH.ENCOUNTER.Milestones"));
  const award = card?.flags?.wildpath?.xpAward ?? null;
  const taken = () => (card?.flags?.wildpath?.xpAward?.given === true) && (ui.notifications.warn(localize("WILDPATH.ENCOUNTER.Given")), true);
  if ( taken() ) return;
  const fought = (await Promise.all((award?.members ?? []).map(uuid => globalThis.fromUuid(uuid)))).filter(Boolean);
  const characters = [...fought, ...partyMembers(game.actors).filter(actor => !fought.some(({uuid}) => uuid === actor.uuid))];
  if ( !characters.length ) return void ui.notifications.warn(localize("WILDPATH.SHARE.NoOne"));
  const boxes = characters.map((actor, index) => `<label class="checkbox"><input type="checkbox" name="character.${index}"${
    (!award || fought.includes(actor)) ? " checked" : ""}> ${escapeHTML(actor.name)}</label>`).join("");
  const answer = await DialogV2.input({classes: ["wildpath", "themed", "theme-light"], window: {title: localize("WILDPATH.ENCOUNTER.Award")},
    content: `<p>${localize("WILDPATH.ENCOUNTER.AwardFormHint")}</p><div class="form-group"><label for="wildpath-award-xp">${
      localize("WILDPATH.ENCOUNTER.AwardAmount")}</label><div class="form-fields"><input id="wildpath-award-xp" type="number" name="xp" min="0" step="1" value="${
      Number(award?.xp) || ""}" autofocus></div></div><fieldset><legend>${localize("WILDPATH.SHARE.Among")}</legend>${boxes}</fieldset>`,
    ok: {label: localize("WILDPATH.ENCOUNTER.AwardGive")}, rejectClose: false});
  if ( !answer ) return;
  const actors = characters.filter((_actor, index) => answer[`character.${index}`] === true);
  // Another GM may have given it while this form was open.
  if ( taken() ) return;
  let given = null;
  try {
    given = await awardXp(answer.xp, actors, {claim: card ? [card, {"flags.wildpath.xpAward.given": true}] : null});
  } catch (error) {
    console.error("Wild Path | awarding experience failed", error);
    return void ui.notifications.error(localize(error instanceof AggregateError ? "WILDPATH.ENCOUNTER.FailedUndo" : "WILDPATH.ENCOUNTER.Failed"));
  }
  if ( !given ) return void ui.notifications.warn(localize("WILDPATH.ENCOUNTER.Nothing"));
  const names = list => list.map(actor => actor.name).join(", ");
  await ChatMessage.create({content: `<p>${escapeHTML(format("WILDPATH.ENCOUNTER.Awarded", {each: given.each, names: names(actors)}))}${
    given.ready.length ? ` ${escapeHTML(format("WILDPATH.ENCOUNTER.LevelUp", {names: names(given.ready)}))}` : ""}</p>`});
}

/** The button of a combat's award card, for a GM, on a card a GM's client wrote. */
export function awardButton(message, html) {
  const award = message.flags?.wildpath?.xpAward;
  if ( !award || !globalThis.game.user?.isGM || !message.author?.isGM ) return;
  const button = cardButton(html, localize(award.given ? "WILDPATH.ENCOUNTER.Given" : "WILDPATH.ENCOUNTER.Award"),
    () => askAndAward({card: message}));
  button.disabled = award.given === true;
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
  globalThis.Hooks?.on?.("deleteToken", (token, options) => void recordFallen(token, options).then(() => removeDeleted(token, options)));
  globalThis.Hooks?.on?.("deleteCombat", combat => void offerAward(combat));
  globalThis.Hooks?.on?.("renderChatMessageHTML", awardButton);
  gmTool({name: "awardXp", title: "WILDPATH.ENCOUNTER.Award", icon: "fa-solid fa-star", run: () => askAndAward()});
}
