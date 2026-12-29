/**
 * Crafting, buying and coins (2024 PHB and DMG, 2026-10-22).
 * - A mundane item takes raw materials worth half its price, and a day's work (8 hours) for each 10 GP of its price.
 * - A magic item takes its rarity's days and gold (Common 5 days and 50 GP to Legendary 250 days and 100,000 GP), half
 *   of each for a consumable (a potion, a scroll). A Spell Scroll takes its spell level's.
 * - Coins are a character's `system.currency` (pp, gp, ep, sp, cp); spending takes the coins it has and breaks one only when they don't add up.
 * - An object's own recipe (`system.recipe`, helpers/recipes.mjs) names its components and a check, and may say other days and gold.
 * shortcut: the tool proficiency and formula of one without a recipe are the GM's to check.
 */
import {kinOf} from "../adapters/foundry-v14-item-outcomes.mjs";

const MAGIC = Object.freeze({common: [5, 50], uncommon: [10, 200], rare: [50, 2000], veryRare: [125, 20000], legendary: [250, 100000]});
const SCROLLS = Object.freeze([[1, 15], [1, 25], [3, 100], [5, 150], [10, 1000], [25, 1500], [40, 10000], [50, 12500], [60, 15000], [120, 50000]]);
/** Each coin's worth in copper, the largest first. */
export const COINS = Object.freeze({pp: 1000, gp: 100, ep: 50, sp: 10, cp: 1});

/** What crafting `item` takes: `{days, cost}` (gold). `scrollLevel` for a Spell Scroll. */
export function craftingPlan({price=0, rarity="", consumable=false, scrollLevel=null}={}) {
  if ( Number.isFinite(Number(scrollLevel)) && (scrollLevel !== null) ) {
    const [days, cost] = SCROLLS[Math.min(Math.max(Math.floor(Number(scrollLevel)), 0), 9)];
    return {days, cost};
  }
  const magic = MAGIC[rarity];
  if ( magic ) return {days: consumable ? Math.ceil(magic[0] / 2) : magic[0], cost: consumable ? magic[1] / 2 : magic[1]};
  const value = Math.max(Number(price) || 0, 0);
  return {days: Math.max(Math.ceil(value / 10), 1), cost: value / 2};
}

/** What crafting an Item takes by its price or rarity, read from its system fields or, for a converted Item without them, its WildPath flags. */
function usualPlan(item) {
  const flags = item.flags?.wildpath;
  return craftingPlan({price: item.system?.price ?? flags?.price, rarity: item.system?.rarity ?? flags?.rarity,
    consumable: flags?.source?.type === "consumable", scrollLevel: flags?.scrollLevel ?? null});
}

/** What crafting an Item takes: the days and gold its recipe says, else the usual ones. */
export function craftingPlanOf(item) {
  const {days, cost} = usualPlan(item), recipe = item.system?.recipe;
  return {days: recipe?.days ?? days, cost: recipe?.cost ?? cost};
}

/**
 * What buying an Item costs in GP: its price, else by its rarity or scroll level twice what crafting takes (2024 DMG:
 * Common 100 to Legendary 200,000, half for a consumable). 0 when it has neither (or is an artifact): not for sale.
 */
export function buyPrice(item) {
  const price = Number(item.system?.price ?? item.flags?.wildpath?.price) || 0;
  return (price > 0) ? price : usualPlan(item).cost * 2;
}

/**
 * Whether an Item is an object that can be handed over, bought or crafted: gear, or an Action that stands for one (an SRD
 * Longbow or Potion of Healing: its price in its flags; a weapon made by hand: its weapon category, which a Bite has none
 * of), not an Action its gear or an effect brings and takes along.
 */
export function isObject(item) {
  const flags = item.flags?.wildpath;
  if ( item.type === "gear" ) return true;
  return !flags?.grantedBy && !flags?.grantedByEffect
    && (Number.isFinite(Number(flags?.price)) || !!item.system?.definition?.attack?.weapon?.category);
}

/** Whether two Items were converted from one: one source Item, or, for spells an object casts, that object (`castBy`). */
function convertedTogether(one, other) {
  const [a, b] = [one, other].map(item => item.flags?.wildpath?.source ?? {});
  if ( a.castBy || b.castBy ) return a.castBy === b.castBy;
  // A spell's id is its spell's, not an object's.
  return !!a.id && (a.id === b.id) && (a.type !== "spell") && (b.type !== "spell");
}

/**
 * The other Items its holder has of the same object, one of each: those converted together (a Longsword's two-handed
 * Action, a Rope's knots) and those sharing a pool (kinOf: a staff's attack and its spells), and theirs in turn. One with
 * the name or the compendium Item of one already taken is another copy (a second Longsword), so it stays: the second
 * Longsword's forms are the second of each.
 * shortcut: variants converted from one Item (Elemental Gems) count as one object, and alike objects are told apart by
 * their Items' order, wrongly once one lacks a form; upgrade when an object's Items share an id of their own.
 */
export function otherForms(item) {
  // Its stored name: to a player an unidentified object's forms are all called the same.
  const marks = each => [each._source?.name ?? each.name, each._stats?.compendiumSource].filter(Boolean);
  const alike = (one, other) => marks(one).some(mark => marks(other).includes(mark));
  const related = member => {
    const kin = kinOf(member);
    return [...item.parent.items].filter(each => (each === member) || (isObject(each) && (convertedTogether(member, each) || kin.includes(each))));
  };
  const place = Math.max(related(item).filter(each => alike(each, item)).indexOf(item), 0);
  const taken = new Set(marks(item));
  const family = new Set([item]);
  // A Set's iteration also visits what is added during it.
  for ( const member of family ) {
    const forms = related(member);
    for ( const form of forms ) {
      if ( marks(form).some(mark => taken.has(mark)) ) continue;
      const copies = forms.filter(each => alike(each, form));
      const own = copies[Math.min(place, copies.length - 1)];
      for ( const mark of [...marks(form), ...marks(own)] ) taken.add(mark);
      family.add(own);
    }
  }
  return [...family].slice(1);
}

/** An object's name without what tells its Items apart ("Dagger (Thrown)", "Staff of Healing (attack) (Two-Handed)"). */
const objectName = name => String(name).replace(/(?:\s*\([^()]*\))+$/, "");

/**
 * What taking `item` from a compendium gives: every Item of its pack that is the same weapon, `item` first: those
 * converted from it under its name (a Dagger and its thrown attack; a renamed copy keeps the source but is another weapon)
 * and the spells it casts (a Staff of Healing's), whichever was taken. None its gear brings along itself (a Sun Blade's
 * attacks: the gear alone). Anything else is `item` alone, as variants share a source too (Elemental Gems).
 */
export async function wholeObject(item) {
  const source = item.flags?.wildpath?.source;
  const pack = (item.inCompendium && !item.parent) ? globalThis.game.packs.get(item.pack) : null;
  if ( !pack || !(source?.castBy || ((source?.type === "weapon") && source.id)) ) return [item];
  const object = source.castBy ?? objectName(item.name);
  const index = await pack.getIndex({fields: ["flags.wildpath.source", "flags.wildpath.grants"]});
  const sourceOf = entry => entry.flags?.wildpath?.source ?? {};
  const weapons = index.filter(entry => (sourceOf(entry).type === "weapon") && (objectName(entry.name) === object));
  const id = source.castBy ? sourceOf(weapons[0] ?? {}).id : source.id;
  // Cast by something else (a potion, a feature).
  if ( !id ) return [item];
  const family = [...weapons.filter(entry => sourceOf(entry).id === id), ...index.filter(entry => sourceOf(entry).castBy === object)];
  const brought = new Set(family.flatMap(entry => entry.flags.wildpath.grants ?? []));
  const others = await Promise.all(family.filter(entry => (entry._id !== item.id) && !brought.has(entry._id))
    .map(entry => pack.getDocument(entry._id)));
  return brought.has(item.id) ? others : [item, ...others];
}

/** The data of a new copy of `item`; one from a compendium names it, as its granted Actions are found there. */
export function newItemData(item, quantity=1) {
  const {_id, ...data} = item.inCompendium ? globalThis.game.items.fromCompendium(item, {clearFolder: true}) : item.toObject();
  return {...data, system: {...data.system, ...("quantity" in (data.system ?? {}) ? {quantity} : {})}};
}

/** A character's coins worth in copper. */
export const coinsInCopper = (currency={}) => Object.entries(COINS).reduce((total, [coin, value]) => total + ((Number(currency[coin]) || 0) * value), 0);

/**
 * Its coins after spending `gold` (in GP); null when it has too little. It pays with the coins it has, the largest first;
 * what they can't pay exactly breaks its smallest coin left, whose change (no electrum) it keeps. All others stay as they are.
 */
export function spendGold(currency={}, gold=0) {
  let rest = Math.round(Number(gold) * 100);
  if ( coinsInCopper(currency) < rest ) return null;
  const left = Object.fromEntries(Object.keys(COINS).map(coin => [coin, Number(currency[coin]) || 0]));
  for ( const [coin, value] of Object.entries(COINS) ) {
    const paid = Math.min(left[coin], Math.floor(rest / value));
    left[coin] -= paid;
    rest -= paid * value;
  }
  if ( !rest ) return left;
  // Each coin divides the next, so every coin still left is worth more than the rest.
  const broken = Object.keys(COINS).findLast(coin => left[coin] > 0);
  left[broken]--;
  let change = COINS[broken] - rest;
  for ( const [coin, value] of Object.entries(COINS).filter(([coin]) => coin !== "ep") ) {
    left[coin] += Math.floor(change / value);
    change %= value;
  }
  return left;
}

/**
 * What each of `count` gets of the coins `found`: every kind split evenly, what is over carried down as smaller coins
 * (no electrum is made), and the copper no one gets (`left`, fewer than `count`).
 */
export function splitCoins(found={}, count=1) {
  const share = {};
  let left = 0;
  for ( const [coin, value] of Object.entries(COINS) ) {
    const carried = (coin === "ep") ? 0 : left;
    const worth = (Math.max(Math.floor(Number(found[coin]) || 0), 0) * value) + carried;
    share[coin] = (count > 0) ? Math.floor(worth / (value * count)) : 0;
    left += worth - carried - (share[coin] * value * count);
  }
  return {share, left};
}

/**
 * Related writes made one after another, each `[document, update]` or, last, a function; when one fails, those made are
 * put back (the latest first) and the error rethrown, so a purchase pays and delivers once. Write what the character
 * gives up (stock, coins, the claim on a craft) before what it gains: a write that can't be put back leaves it short,
 * with an AggregateError, never paid twice. shortcut: separate updates, not one; upgrade if Foundry gains multi-document
 * transactions.
 */
export async function writeInOrder(writes) {
  const undo = [];
  try {
    for ( const write of writes ) {
      if ( typeof write === "function" ) {
        await write();
        continue;
      }
      const [document, data] = write;
      const before = structuredClone(Object.fromEntries(Object.keys(data).map(path =>
        [path, path.split(".").reduce((value, key) => value?.[key], document)])));
      await document.update(data);
      undo.unshift(() => document.update(before));
    }
  } catch (error) {
    try {
      for ( const step of undo ) await step();
    } catch (failed) {
      throw new AggregateError([error, failed], "A write failed and what it had written could not be put back.");
    }
    throw error;
  }
}

/** Gives `actor` a new copy of `item` and its other forms (wholeObject), as writeInOrder's last step. Returns the Items made. */
export async function giveItem(actor, item, quantity=1) {
  const data = (await wholeObject(item)).map(form => newItemData(form, quantity));
  // Foundry leaves a refused creation (a _preCreate or hook returning false, invalid data) out of what it made.
  const created = await actor.createEmbeddedDocuments("Item", data);
  if ( created?.length === data.length ) return created;
  if ( created?.length ) await actor.deleteEmbeddedDocuments("Item", created.map(made => made.id));
  throw new Error(`${item.name} could not be created on ${actor.name}.`);
}
