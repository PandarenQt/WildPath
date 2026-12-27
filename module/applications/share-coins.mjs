import {COINS, splitCoins, writeInOrder} from "../helpers/crafting.mjs";
import {partyMembers} from "./party-rest.mjs";

/**
 * Sharing coins (2026-12-27): a GM tool among the Token controls. The coins found are split evenly among the player
 * characters the GM ticks and added to their purses; the chat says what each got and what could not be split.
 */

const localize = key => globalThis.game?.i18n?.localize?.(key) ?? key;
const format = (key, data) => globalThis.game?.i18n?.format?.(key, data) ?? key;
const COIN_KEYS = Object.freeze(Object.keys(COINS));

/** Split `found` among `actors` and write each purse, all or none; null when there is too little for a coin each. */
export async function shareCoins(found, actors) {
  const {share, left} = splitCoins(found, actors.length);
  if ( !COIN_KEYS.some(coin => share[coin]) ) return null;
  // Added coin by coin: spendGold would change a purse into platinum.
  await writeInOrder(actors.map(actor => [actor, {"system.currency": Object.fromEntries(COIN_KEYS.map(coin =>
    [coin, (Number(actor.system.currency?.[coin]) || 0) + share[coin]]))}]));
  return {share, left};
}

/** Ask the GM for the coins and who shares them, share them, and say so in the chat. */
export async function askAndShare({game=globalThis.game, ChatMessage=globalThis.ChatMessage, ui=globalThis.ui}={}) {
  const {applications: {api: {DialogV2}}, utils: {escapeHTML}} = globalThis.foundry;
  const characters = partyMembers(game.actors);
  if ( !characters.length ) return void ui.notifications.warn(localize("WILDPATH.SHARE.NoOne"));
  const amounts = COIN_KEYS.map(coin => `<div class="form-group"><label for="wildpath-share-${coin}">${localize(`WILDPATH.COINS.${coin}`)}</label>
    <div class="form-fields"><input id="wildpath-share-${coin}" type="number" name="${coin}" min="0" step="1"${coin === "pp" ? " autofocus" : ""}></div></div>`).join("");
  const boxes = characters.map((actor, index) =>
    `<label class="checkbox"><input type="checkbox" name="character.${index}" checked> ${escapeHTML(actor.name)}</label>`).join("");
  const answer = await DialogV2.input({classes: ["wildpath", "themed", "theme-light"], window: {title: localize("WILDPATH.SHARE.Title")},
    content: `<p>${localize("WILDPATH.SHARE.Hint")}</p>${amounts}<fieldset><legend>${localize("WILDPATH.SHARE.Among")}</legend>${boxes}</fieldset>`,
    ok: {label: localize("WILDPATH.SHARE.Share")}, rejectClose: false});
  if ( !answer ) return;
  const actors = characters.filter((_actor, index) => answer[`character.${index}`] === true);
  let shared = null;
  try {
    shared = await shareCoins(answer, actors);
  } catch (error) {
    console.error("Wild Path | sharing coins failed", error);
    return void ui.notifications.error(localize(error instanceof AggregateError ? "WILDPATH.SHARE.FailedUndo" : "WILDPATH.SHARE.Failed"));
  }
  if ( !shared ) return void ui.notifications.warn(localize("WILDPATH.SHARE.Nothing"));
  const coins = COIN_KEYS.filter(coin => shared.share[coin]).map(coin => `${shared.share[coin]} ${localize(`WILDPATH.COINS.${coin}`)}`).join(", ");
  await ChatMessage.create({content: `<p>${escapeHTML(format("WILDPATH.SHARE.Done", {coins, names: actors.map(actor => actor.name).join(", ")}))}</p>${
    shared.left ? `<p>${format("WILDPATH.SHARE.Left", {coins: `${shared.left} ${localize("WILDPATH.COINS.cp")}`})}</p>` : ""}`});
}

export function registerShareCoins() {
  globalThis.Hooks?.on?.("getSceneControlButtons", controls => {
    const tokens = controls?.tokens;
    if ( !tokens?.tools || !globalThis.game?.user?.isGM ) return;
    tokens.tools.shareCoins = {name: "shareCoins", title: "WILDPATH.SHARE.Title", icon: "fa-solid fa-coins", button: true,
      order: Object.keys(tokens.tools).length + 1, onChange: () => void askAndShare()};
  });
}
