/**
 * 2024 Portent (Diviner): "Whenever you finish a Long Rest, roll two d20s and record the numbers rolled. You can replace
 * any D20 Test made by you or a creature that you can see with one of these foretelling rolls ... only once per turn."
 * By the maintainer's ruling (2026-10-20) it is used once the d20 is rolled, replacing it. Its dice are the Diviner's
 * `flags.wildpath.portent` (`{"1": 14, "2": 3}`: 0 is used); its turn the `portentTurn` flag. Its feature carries how
 * many it rolls (`flags.wildpath.portentDice`: three from level 14, Greater Portent).
 * - An Action's d20: the runtime offers each Diviner who may (portentOffer), the pipeline asks (portentReplace), and
 *   its die is spent in the Action's transaction (portentPayment).
 * - A sheet roll's or initiative's card: a Portent button for the Diviner's owner; the active GM applies it.
 */

import {evaluateValueExpression} from "../helpers/value-expressions.mjs";
import {combatantOf, combatOf} from "./foundry-v14-creature-tokens.mjs";
import {combatTurnKey} from "../helpers/combat.mjs";
import {reactionPolicyOf} from "../helpers/automation-events.mjs";
import {ownCharacterFirst} from "../helpers/related-creatures.mjs";
import {relationsToSource} from "./foundry-v14-reaction-provider.mjs";
import {claimCard, isRecentRoll} from "../helpers/chat-card-view-model.mjs";
import {requestShownDice} from "./foundry-digital-roll-provider.mjs";

type Data = Record<string, any>;
export const PORTENT_QUERY = "wildpath.portent";

/** Its feature's reaction setting (When it matters by default). */
const policyOf = reactionPolicyOf as (item: unknown) => string;

/** A foretelling roll not yet used. */
export interface PortentDie {slot: string; value: number}

/** Its foretelling rolls not yet used, by slot. */
export function portentDice(actor: Data | null | undefined): PortentDie[] {
  return Object.entries(actor?.flags?.wildpath?.portent ?? {}).map(([slot, value]) => ({slot, value: Math.trunc(Number(value))}))
    .filter(die => (die.value >= 1) && (die.value <= 20));
}

/** Its Portent feature: an active Item with `portentDice`, or null. */
export function portentFeature(actor: Data | null | undefined): Data | null {
  return [...(actor?.items ?? [])].find((item: Data) => (item.system?.active !== false) && item.flags?.wildpath?.portentDice) ?? null;
}

/** Whoever answers for a creature's choice (a Diviner's Portent, an ally's offer): its active players, and the active GM. */
export function controllerAuthority(actor: Data, game: Data): {kind: "specific"; userIds: string[]} {
  const players = [...(game.users?.values?.() ?? [])].filter((user: Data) => user.active && !user.isGM && actor.testUserPermission?.(user, "OWNER"))
    .sort(ownCharacterFirst(actor)).map((user: Data) => user.id);
  return {kind: "specific", userIds: [...players, game.users?.activeGM?.id].filter(Boolean)};
}

/**
 * The Diviners on its Scene who may replace a d20 that `rollerToken` (a TokenDocument) rolls now: with an unused die,
 * not used this turn, not set to Never (its feature's reaction policy), and the roller itself or seeing it
 * (relationsToSource: sight, light, walls). A GM-hidden roller is never offered to a player's Diviner.
 */
export function portentHolders(rollerToken: Data | null | undefined, game: Data): {actor: Data; token: Data; dice: PortentDie[]}[] {
  const scene = rollerToken?.parent;
  if ( !rollerToken || !scene?.tokens ) return [];
  const relations = relationsToSource(scene, {source: {tokenId: rollerToken.id}}) as Record<string, {sees: boolean}>;
  const holders = [];
  const seen = new Set<string>();
  for ( const token of scene.tokens as Iterable<Data> ) {
    const actor = token.actor;
    const feature = portentFeature(actor);
    const dice = portentDice(actor);
    if ( !feature || !dice.length || seen.has(actor.uuid) || (policyOf(feature) === "never") ) continue;
    const turn = combatTurnKey(actor, game);
    if ( (turn !== null) && (actor.flags?.wildpath?.portentTurn === turn) ) continue;
    if ( rollerToken.hidden && actor.hasPlayerOwner ) continue;
    if ( (token.id !== rollerToken.id) && !relations[token.id]?.sees ) continue;
    seen.add(actor.uuid);
    holders.push({actor, token, dice});
  }
  return holders;
}

/**
 * Portent's offer for an Action's d20 rolled by `rollerToken` (`attack.portent`, `check.portent`, a save's), or null.
 * `register` is handed each Diviner, who pays in the Action's transaction.
 */
export function portentOffer(rollerToken: Data | null | undefined, game: Data, {register}: {register?: (actor: Data) => void} = {}) {
  const holders = portentHolders(rollerToken, game);
  if ( !holders.length ) return null;
  for ( const {actor} of holders ) register?.(actor);
  const format = (key: string, data: Data) => game.i18n?.format?.(key, data) ?? key;
  // `asks`: set to Ask (or Always, which asks too, as someone picks the die), it is offered on every d20, not only one a die could change.
  return {holders: holders.map(({actor, dice}) => ({holderRef: actor.uuid, authority: controllerAuthority(actor, game),
    ...(["ask", "always"].includes(policyOf(portentFeature(actor))) ? {asks: true} : {}),
    label: format("WILDPATH.PORTENT.Offer", {name: actor.name ?? "", roller: rollerToken?.name ?? ""}),
    dice: dice.map(die => ({...die, label: format("WILDPATH.PORTENT.Use", {value: die.value}), plan: portentPayment(actor, die, game)}))}))};
}

/** Using a die, paid in the Action's transaction: its slot becomes 0 and the turn is marked (rolled back with it). */
export function portentPayment(actor: Data, die: PortentDie, game: Data) {
  const slotPath = `flags.wildpath.portent.${die.slot}`;
  const turn = combatTurnKey(actor, game);
  const turnPath = "flags.wildpath.portentTurn";
  return {updates: {[slotPath]: 0, ...(turn ? {[turnPath]: turn} : {})},
    payments: [{path: slotPath, resourceId: "portent", from: die.value, to: 0}],
    ...(turn ? {path: turnPath, from: actor.flags?.wildpath?.portentTurn ?? null} : {})};
}

/**
 * Whether a card's d20 may still be changed: an unrerolled sheet roll or an initiative roll, recent, not changed yet. Not a
 * Search card (`search`): the GM searches on its first total at once, so a changed total would find no one.
 */
export function offerable(message: Data): boolean {
  const flags = message.flags ?? {};
  return Boolean(((flags.wildpath?.rollTest && !flags.wildpath.rollTest.rerolled && !flags.wildpath.rollTest.search) || flags.core?.initiativeRoll)
    && !flags.wildpath?.testOfferUsed && !flags.wildpath?.portentUsed && isRecentRoll(message));
}

/** After a Long Rest: its foretelling rolls, rolled anew (any unused ones are lost), shown to its owner and the GM. */
export async function rollPortentDice(actor: Data, game: Data) {
  const feature = portentFeature(actor);
  if ( !feature ) return;
  const count = Math.trunc(Number(evaluateValueExpression(feature.flags.wildpath.portentDice, {actor, actorSystem: actor.system}).value) || 0);
  if ( count < 1 ) return;
  // Each die its own roll by the table's dice (a physical roller types each). One closed unrolled is not rolled: the old
  // dice are lost all the same.
  // Named for its creature: a GM's Party Rest asks the GM for each Diviner's dice.
  const title = game.i18n.format("WILDPATH.ROLL.Whose", {name: actor.name, roll: game.i18n.localize("WILDPATH.PORTENT.Title")});
  const rolls: Data[] = [];
  for ( let index = 0; index < count; index++ ) {
    const shown = await requestShownDice("1d20", {title, game});
    if ( !shown ) break;
    rolls.push(shown.roll);
  }
  const values: number[] = rolls.map(roll => Number(roll.total));
  const {ChatMessage, foundry} = globalThis as unknown as Data;
  if ( rolls.length ) await ChatMessage.create({speaker: ChatMessage.getSpeaker({actor}), rolls, flavor: foundry.utils.escapeHTML(game.i18n.format("WILDPATH.PORTENT.Rolled",
    {name: feature.name ?? "", values: values.join(", ")}))}, {messageMode: "gm"});
  const slots = Object.fromEntries(Array.from({length: Math.max(count, 3)}, (_, index) => [String(index + 1), values[index] ?? 0]));
  await actor.update({"flags.wildpath.portent": slots, "flags.wildpath.portentTurn": null});
}

/**
 * A card's d20 with a foretelling roll in its place: the new total (its kept d20 out, `value` in), at least the roll's
 * floor (`totalMinimum`: a sheet roll's Indomitable Might, on its card's rollTest flags).
 */
export function replacedTotal(roll: Data | null | undefined, value: number, totalMinimum: number | null = null): number | null {
  const die = (roll?.dice ?? []).find((term: Data) => Number(term.faces) === 20);
  if ( !die || !Number.isFinite(Number(roll?.total)) ) return null;
  const total = Number(roll!.total) - Number(die.total) + value;
  return (Number(totalMinimum) > total) ? Number(totalMinimum) : total;
}

/**
 * The active GM replaces a card's d20 (a sheet roll's, an initiative roll's) with `holderUuid`'s die `slot`: a new card
 * with the total, the old one marked, the initiative updated, the die spent. Refused unless `user` owns the Diviner and
 * may use it on that roller now.
 */
async function applyToCard(data: Data, user: Data, game: Data, fromUuid: (uuid: string) => Promise<Data | null>) {
  const message = game.messages?.get(String(data.messageId));
  // One claim of the card at a time here, by any spender (a Heroic Inspiration reroll too): each reads what the last wrote.
  return (message && await claimCard(message, () => applyClaimed(message, data, user, game, fromUuid))) || {ok: false};
}

async function applyClaimed(message: Data, {holderUuid, slot}: Data, user: Data, game: Data, fromUuid: (uuid: string) => Promise<Data | null>) {
  const holder = await fromUuid(String(holderUuid));
  const rollerToken = rollerTokenOf(message, game);
  const allowed = portentHolders(rollerToken, game).find(entry => entry.actor.uuid === holder?.uuid);
  const die = allowed?.dice.find(entry => entry.slot === String(slot));
  if ( !offerable(message) || !holder || !die || !holder.testUserPermission?.(user, "OWNER") ) return {ok: false};
  const total = replacedTotal(message.rolls?.[0], die.value, Number(message.flags?.wildpath?.rollTest?.totalMinimum) || null);
  if ( total === null ) return {ok: false};
  // The card is claimed before the die is spent: a second query for it finds it used.
  await message.update({"flags.wildpath.portentUsed": true, ...(message.flags?.wildpath?.rollTest ? {"flags.wildpath.rollTest.rerolled": true} : {})});
  if ( !(Number(holder.flags?.wildpath?.portent?.[die.slot]) > 0) ) console.warn(`Wild Path | ${holder.name}'s foretelling roll ${die.slot} was already used`);
  await holder.update(portentPayment(holder, die, game).updates);
  if ( message.flags?.core?.initiativeRoll ) {
    // Its Combatant in its own combat, started or not (initiative comes first), not the one the GM's tracker shows.
    const combat = combatOf(rollerToken, game);
    const combatant = combatantOf(rollerToken, combat) as Data | null;
    // Identical monsters shared this roll: those still at its total go with it.
    const group = (message.flags?.wildpath?.initiativeGroup ?? []).map((id: string) => (combat as Data | null)?.combatants.get(id))
      .filter((entry: Data | undefined) => entry && (entry !== combatant) && (entry.initiative === message.rolls[0].total));
    for ( const entry of combatant ? [combatant, ...group] : [] ) await entry.update({initiative: total});
  }
  const {ChatMessage, foundry} = globalThis as unknown as Data;
  await ChatMessage.create({speaker: message.speaker, content: `<p>${foundry.utils.escapeHTML(game.i18n.format("WILDPATH.PORTENT.Replaced",
    {name: holder.name ?? "", value: die.value, total}))}</p>`,
  flags: {wildpath: {portentFor: message.id, ...(message.flags?.wildpath?.rollTest
    ? {rollTest: {...message.flags.wildpath.rollTest, rerolled: true, total}} : {})}}});
  return {ok: true, total};
}

/** The Token that rolled a card (its speaker's), or null. */
function rollerTokenOf(message: Data | null | undefined, game: Data): Data | null {
  const speaker = message?.speaker ?? {};
  return speaker.token ? game.scenes?.get(speaker.scene)?.tokens?.get(speaker.token) ?? null : null;
}

/** The Portent button on sheet-roll and initiative cards, and the GM's query applying it. Called at `init`. */
export function registerPortent() {
  const {CONFIG, Hooks} = globalThis as unknown as Data;
  const fromUuid = (uuid: string) => (globalThis as unknown as Data).fromUuid(uuid) as Promise<Data | null>;
  CONFIG.queries[PORTENT_QUERY] = (data: Data, {user}: {user: Data}) => {
    const game = (globalThis as unknown as Data).game;
    return game.user.isGM ? applyToCard(data, user, game, fromUuid) : {ok: false};
  };
  Hooks.on("renderChatMessageHTML", (message: Data, html: HTMLElement) => {
    const game = (globalThis as unknown as Data).game;
    if ( !offerable(message) ) return;
    // This user's own Diviners (a GM's: those no player owns).
    const mine = portentHolders(rollerTokenOf(message, game), game).filter(({actor}) => (game.user.isGM ? !actor.hasPlayerOwner : actor.isOwner));
    for ( const {actor, dice} of mine ) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "wildpath-chat-button";
      button.textContent = game.i18n.format("WILDPATH.PORTENT.Button", {name: actor.name ?? ""});
      button.addEventListener("click", async () => {
        const slot = await chooseDie(dice);
        if ( !slot ) return;
        button.disabled = true;
        const data = {messageId: message.id, holderUuid: actor.uuid, slot};
        const result = (game.users.activeGM?.id === game.user.id) ? await applyToCard(data, game.user, game, fromUuid)
          : await game.users.activeGM?.query(PORTENT_QUERY, data, {timeout: 15000}).catch(() => ({ok: false}));
        if ( !result?.ok ) button.disabled = false;
      });
      (html.querySelector(".message-content") ?? html).append(button);
    }
  });
}

/** Which foretelling roll to use: its slot, or null when closed. */
async function chooseDie(dice: PortentDie[]): Promise<string | null> {
  const {foundry, game} = globalThis as unknown as Data;
  const options = dice.map(die => `<option value="${die.slot}">${die.value}</option>`).join("");
  const answer = await foundry.applications.api.DialogV2.input({classes: ["wildpath", "themed", "theme-light"], window: {title: game.i18n.localize("WILDPATH.PORTENT.Title")},
    content: `<label>${game.i18n.localize("WILDPATH.PORTENT.Choose")} <select name="slot">${options}</select></label>`,
    ok: {label: game.i18n.localize("WILDPATH.PORTENT.Replace")}, rejectClose: false});
  return answer?.slot ? String(answer.slot) : null;
}
