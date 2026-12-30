import {actionDefinitionFromAction} from "../helpers/action-definitions.mjs";
import {actionLines} from "../adapters/foundry-v14-prompt-adapter.mjs";
import {foundryActorSystemSnapshot} from "../adapters/foundry-v14-actor-system-adapter.mjs";
import {unidentifiedName} from "../helpers/effect-sources.mjs";
import {itemStage, stageNames} from "../helpers/item-stages.mjs";
import {actionNumbers} from "../resolvers/foundry-multiplayer-runtime.mjs";

/**
 * What a piece of gear is, as `[label, text, later]`: `later` for what a tooltip can leave to its full level. A player's
 * unidentified one has no price, which would say that it is more than it looks, and no stage.
 */
export function gearFacts(item) {
  const localize = key => game.i18n.localize(`WILDPATH.ITEMSHEET.${key}`);
  const hidden = !game.user?.isGM && (unidentifiedName(item) !== null);
  const {weight, price, slot, armor} = item.system;
  const metal = item.flags?.wildpath?.metal;
  const stage = hidden ? null : stageNames(item)[itemStage(item) - 1];
  return [["WeightLabel", weight, true], ...(hidden ? [] : [["Price", price, true]]), ...(slot ? [["Slot", slot]] : []),
    ...(armor ? [["Armor", localize(`ArmorKind.${armor}`)]] : []), ...((armor && metal) ? [["Metal", localize(`MetalKind.${metal}`), true]] : []),
    ...(stage ? [["Stage", stage]] : [])].map(([key, text, later=false]) => [localize(key), text, later]);
}

/**
 * What an Action Item does, as the action bar's tooltip says it ([label, text] lines: range, to hit, damage, save): with
 * its creature's own numbers, or as it is written for one in no creature's hands (a compendium's). Empty for one that
 * can't be read, and for a player's unidentified one. `costs`: whether the first says what it spends.
 * @param {{actor?: any, system?: any}} item
 * @param {{costs?: boolean}} [options]
 * @returns {Array<[string, string]>}
 */
export function itemActionLines(item, {costs=true}={}) {
  if ( !game.user?.isGM && (unidentifiedName(item) !== null) ) return [];
  const actor = item.actor ?? null;
  const {ok, definition} = actionDefinitionFromAction(item, {actorSystem: actor?.system ?? null});
  if ( !ok ) return [];
  const lines = actionLines({definition, actorSystem: actor ? foundryActorSystemSnapshot(actor) : {},
    numbers: actor ? castLevel => actionNumbers(actor, definition, item, {castLevel}) : {}});
  // One that can't be paid now, or that no creature holds, has no payment to name: its Action or Bonus Action, as written.
  const spends = game.i18n.localize("WILDPATH.PROMPT.Configure.Spends");
  if ( !costs ) return lines.filter(([label]) => label !== spends);
  const written = (definition.costs?.allOf ?? definition.costs?.anyOf?.[0] ?? [])
    .map(({capability}) => CONFIG.WILDPATH.ECONOMY_RESOURCES[`economy.${capability}`]?.label).filter(Boolean);
  return (!written.length || lines.some(([label]) => label === spends)) ? lines
    : [[spends, written.map(label => game.i18n.localize(label)).join(", ")], ...lines];
}
