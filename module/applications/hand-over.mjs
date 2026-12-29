import {ownPools} from "../adapters/foundry-v14-item-outcomes.mjs";
import {donningOf, payDonning} from "../helpers/combat.mjs";
import {giveItem, isObject, otherForms, wholeObject} from "../helpers/crafting.mjs";
import {unattunedOnArrival, unremovable} from "../helpers/effect-sources.mjs";
import {grantedResourcesFromRuleElements} from "../helpers/rule-elements.mjs";
import {noticeText} from "../helpers/gm-notice.mjs";

/**
 * The stored pools of `items` (a wand's charges, a drunk potion's use), to go with them to another creature. Not one named
 * by a brought Action's own id, as that Action is made anew there; nor what was added to a maximum by hand, which would
 * keep the pool after its Item has gone (stalePoolIds). A pool nothing refills stays behind with another Item that grants it
 * (a second Potion of Healing, stowed cargo too): the spent use was that one's.
 */
function carriedPools(items) {
  const actor = items[0]?.parent;
  const ids = new Set(items.flatMap(ownPools));
  if ( !ids.size ) return [];
  const brought = [...actor.items].filter(other => items.some(item => other.flags?.wildpath?.grantedBy === item.id)).map(other => other.id);
  const kept = [...actor.items].filter(other => !items.includes(other) && !brought.includes(other.id))
    .map(other => ({ruleElements: other.system?.ruleElements ?? [], source: {type: "item", id: other.id}}));
  const stays = new Set(grantedResourcesFromRuleElements(kept, {actor, actorSystem: actor.system, conditions: [...(actor.statuses ?? [])]})
    .filter(grant => (grant.recovery === "none") && !grant.regain && !grant.recharge).map(grant => grant.id));
  return actor.toObject(true).system.pools.filter(pool => ids.has(pool.id) && !stays.has(pool.id) && !brought.some(id => pool.id.includes(id)))
    .map(pool => ({...pool, base: 0, bonus: 0}));
}

/**
 * An Item dropped on `actor`'s sheet (a creature's or a vehicle's), whose `create` makes the copy (null when it may not).
 * An object from another Actor this user owns moves, not copies, with its other forms (a Longsword's two-handed Action).
 * So does any enchanted Item (an infusion): two copies would both count against its creator's limit. A compendium's
 * creature keeps its own.
 * What its giver wears comes off first, at what that costs in an encounter (payDonning); what holds itself to its giver (`unremovable`) stays; a GM hands it over free.
 * On a vehicle an object is stowed (`system.active` false): cargo gives the vehicle no rules and is no Action of its.
 * @param {Actor} actor
 * @param {Item} item
 * @param {(item: Item) => Promise<Item|null>} create
 * @returns {Promise<{created: Item|null, given: boolean}>}
 */
export async function receiveItem(actor, item, create) {
  const from = item.parent;
  if ( from?.uuid === actor.uuid ) return {created: await create(item), given: false};
  const given = (from?.documentName === "Actor") && !from.pack && from.isOwner
    && (isObject(item) || [...(item.effects ?? [])].some(effect => effect.flags?.wildpath?.enchantment));
  const refusal = (!given || game.user?.isGM) ? null : unremovable(item, from).length ? "Unremovable" : (item.system?.active !== false) ? await payDonning(item, from) : null;
  if ( refusal ) {
    ui.notifications.warn(noticeText(game.i18n.format(`WILDPATH.SHEET.${refusal}`, {name: item.name})));
    return {created: null, given};
  }
  // A weapon from a compendium comes with all its attacks and spells.
  const [first, ...forms] = given ? [item, ...otherForms(item)] : await wholeObject(item);
  const receive = async dropped => {
    const copy = await create(dropped);
    if ( !copy ) return copy;
    // Its giver loses it only once it is here; moving it ends none of its enchantments (`effect.ended`).
    if ( given ) await dropped.delete({wildpath: {ended: false}});
    // Attunement belongs to a creature: what arrives attuned needs attuning again (Q107 (a)'s default).
    const unattuned = unattunedOnArrival(copy);
    const changes = {...unattuned.system};
    if ( isObject(copy) && (actor.type === "vehicle") ) changes["system.active"] = false;
    // Armor or a Shield given in a fight is not put on at once either.
    else if ( donningOf(copy, actor) ) changes["system.active"] = false;
    // Gear is equipped on the sheet; a weapon or potion Action has no such switch there, so it is ready again.
    else if ( isObject(copy) && (copy.type === "action") && (from?.type === "vehicle") ) changes["system.active"] = true;
    if ( Object.keys(changes).length ) await copy.update(changes);
    if ( unattuned.effects.length ) await copy.updateEmbeddedDocuments("ActiveEffect", unattuned.effects);
    return copy;
  };
  // Stored before the Items come, so none of their pools starts full or is rolled again.
  const pools = (given && actor.isOwner) ? carriedPools([item, ...forms]) : [];
  if ( pools.length ) await actor.addPools(() => pools);
  const created = await receive(first);
  if ( !created && pools.length ) await actor.syncItemRecords({prune: true});
  if ( created ) for ( const form of forms ) await receive(form);
  return {created, given};
}

/**
 * Moves `item` from its creature to `to` for an Action (an item row's take or give), with its other forms; only `one` of a
 * stack of gear, but all of a stack that is attuned or has uses of its own, which is one thing. Returns what arrived, or null for what is no object (a creature's own Action) or could not be made.
 */
export async function handItem(item, to, {one=false}={}) {
  if ( !isObject(item) ) return null;
  const quantity = Number(item.system?.quantity);
  if ( one && (item.type === "gear") && (quantity > 1) && (item.system.attunement !== "attuned") && !ownPools(item).length ) {
    for ( const form of otherForms(item) ) await giveItem(to, form);
    const [given] = await giveItem(to, item, 1);
    await item.update({"system.quantity": quantity - 1});
    return given;
  }
  return (await receiveItem(to, item, each => Item.implementation.create(each.toObject(), {parent: to, keepId: !to.items.has(each.id)}))).created;
}
