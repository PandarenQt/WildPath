/**
 * Giving gear and coins to another player's character, and taking gear from a dead creature or one the GM opened. A
 * player may write only their own creatures, so every hand-over runs on the active GM's client, asked by query; the GM's
 * client checks who asks, how far the two stand apart and what is handed over, and asks the receiver's player.
 *
 * shortcut: neither costs anything in combat but taking off worn armor (payDonning), and a wall between two adjacent creatures is not noticed; upgrade when a
 * table wants either.
 */
import {tokenDistance} from "../adapters/foundry-v14-auras.mjs";
import {deadCreature} from "../adapters/foundry-v14-creature-tokens.mjs";
import {ownPools} from "../adapters/foundry-v14-item-outcomes.mjs";
import {isLocked} from "../adapters/foundry-v14-locks.mjs";
import {INCAPACITATING} from "../adapters/foundry-v14-occupancy.mjs";
import {donningOf, payDonning} from "../helpers/combat.mjs";
import {COINS, giveItem, isObject, otherForms, writeInOrder} from "../helpers/crafting.mjs";
import {checkText, rollCheck} from "../helpers/recipes.mjs";
import {shownName, unremovable} from "../helpers/effect-sources.mjs";
import {askForm} from "./ability-scores.mjs";
import {format, localize} from "./gm-tool.mjs";
import {receiveItem} from "./hand-over.mjs";
import {partyMembers} from "./party-rest.mjs";
import {noticeText} from "../helpers/gm-notice.mjs";

/** How near both must stand, in feet. */
const REACH = 5;
/** How long a receiver has to answer, and how long its giver's client then waits for the GM's. */
const ANSWER_MS = 60_000;
const COIN_KEYS = Object.keys(COINS);
export const HAND_OVER_QUERY = "wildpath.handOver";
export const HAND_OVER_CONSENT_QUERY = "wildpath.handOverConsent";

type Coins = Record<string, number>;
interface User {id: string; isGM?: boolean; active?: boolean; viewedScene?: string | null; character?: {uuid: string} | null;
  query?(name: string, data: object, options: object): Promise<unknown>}
interface Check {ability?: string; skill?: string; tool?: string; dc: number}
interface Item {id: string; name: string; img?: string; type: string; parent?: Actor; flags?: {wildpath?: Record<string, unknown>};
  system: {quantity?: number; attuned?: boolean; active?: boolean; harvest?: Check | null}; toObject(): object}
interface Actor {id: string; uuid: string; name: string; type: string; isOwner?: boolean; hasPlayerOwner?: boolean; statuses?: Iterable<string>;
  flags?: {wildpath?: Record<string, unknown>}; items: Iterable<Item> & {get(id: string): Item | undefined; has?(id: string): boolean};
  system: {currency?: Coins; details?: {type?: string}}; canAfford?(costs: Record<string, number>): boolean; spendResource(id: string, amount: number): Promise<boolean>;
  deleteEmbeddedDocuments(type: string, ids: string[], options?: object): Promise<unknown>;
  testUserPermission(user: User, level: string): boolean}
interface Token {id: string; name?: string; hidden?: boolean; actor?: Actor | null; parent?: Scene | null}
interface Scene {id: string; tokens: Iterable<Token>}
interface Game {user: User; users: Iterable<User> & {activeGM?: User | null}; scenes: {get(id: string): Scene | undefined}; actors: Iterable<Actor>;
  wildpath?: {handOver?(data: HandOver): Promise<Answer>}}

/** Gear as a stack that can be split and joined. */
type Stack = Item & {system: {attunement?: string}; effects?: Iterable<{flags?: {wildpath?: {enchantment?: unknown}}}>; update(data: object): Promise<unknown>};

/** What a client asks: to give an Item (`quantity` of a stack) and coins, to list what a creature has to take, or to take some of it. */
export interface HandOver {op: "give" | "search" | "take"; from: string; to: string; itemId?: string | null; quantity?: number | null; coins?: Coins;
  itemIds?: string[]}
export interface Answer {ok: boolean; reason?: string; items?: Array<{id: string; name: string; img?: string; quantity: number; check?: Omit<Check, "dc">}>}

const refused = (reason: string): Answer => ({ok: false, reason});
const tokensOf = (actor: Actor, scene: Scene | null | undefined) => [...(scene?.tokens ?? [])].filter(token => token.actor?.uuid === actor.uuid);

/** The feet between the nearest Tokens of two creatures on `scene`, or null when either has none there. Hidden ones of `other` don't count. */
function feetBetween(actor: Actor, other: Actor, scene: Scene | null | undefined): number | null {
  const distances = tokensOf(actor, scene).flatMap(token => tokensOf(other, scene).filter(near => !near.hidden)
    .map(near => tokenDistance(token as never, near as never)).filter(feet => feet !== null));
  return distances.length ? Math.min(...distances) : null;
}

/** Whether players may take what `actor` has: it is no player's, and dead or opened by the GM (`flags.wildpath.openToTake`) with its lock, if any, open too. */
export const canBeSearched = (actor: Actor | null | undefined): boolean => !!actor && !actor.hasPlayerOwner
  && (deadCreature(actor) || ((actor.flags?.wildpath?.openToTake === true) && !isLocked(actor)));

/**
 * The objects `actor` has, each once (not again for its other forms: a Longsword's two-handed Action). A dead creature's
 * special weapons (2024: a Frost Giant's Frost Axe, useless to anyone else) are Actions without a price: left out, unless
 * the GM opened it, so a weapon made by hand can still be handed out. A broken object (a chest) has no such weapons: all it holds is listed.
 * What is harvested from a creature (gear with `system.harvest`) is part of it while it lives.
 */
export function objectsOf(actor: Actor): Item[] {
  const pricedOnly = (actor.type === "npc") && (actor.system.details?.type !== "object") && deadCreature(actor) && (actor.flags?.wildpath?.openToTake !== true);
  const living = (actor.type === "npc") && !actor.hasPlayerOwner && !deadCreature(actor);
  const forms = new Set<Item>();
  return [...actor.items].filter(item => {
    if ( living && item.system.harvest ) return false;
    if ( pricedOnly && (item.type === "action") && !Number.isFinite(Number(item.flags?.wildpath?.price)) ) return false;
    if ( forms.has(item) || !(isObject as (item: Item) => boolean)(item) ) return false;
    for ( const form of (otherForms as (item: Item) => Item[])(item) ) forms.add(form);
    return true;
  });
}

/** Who `from` can give to: the players' characters within reach on `scene`, and those that don't both stand on it. */
export const receiversFor = (from: Actor, {actors, scene}: {actors: Iterable<Actor>; scene?: Scene | null}): Actor[] =>
  (partyMembers([...actors] as never) as unknown as Actor[]).filter(actor => (actor.uuid !== from.uuid) && ((feetBetween(from, actor, scene) ?? 0) <= REACH));

/** "3 gp, 5 sp". */
const coinText = (coins: Coins) => COIN_KEYS.filter(coin => coins[coin]).map(coin => `${coins[coin]} ${localize(`WILDPATH.COINS.${coin}`)}`).join(", ");
/** What is handed over, in words: "Arrows (5), 3 gp". */
const goodsText = (item: Item | null | undefined, quantity: number, coins: Coins) => [
  item ? `${(shownName as (item: Item) => string)(item)}${quantity > 1 ? ` (${quantity})` : ""}` : "", coinText(coins)].filter(Boolean).join(", ");

export function createHandOver({game, fromUuid, askConsent, createItem, post, logger=console}: {
  game: Game; fromUuid: (uuid: string) => unknown;
  /** Ask this client's user whether the receiver takes it. */
  askConsent: (data: {giver: string; receiver: string; goods: string}) => Promise<boolean>;
  createItem: (item: Item, actor: Actor) => Promise<Item | null>; post: (text: string) => unknown; logger?: Pick<Console, "error">;
}) {
  // One hand-over writes at a time, checked again just before, so two of one Item or purse never both pass.
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T,>(run: () => Promise<T>): Promise<T> => {
    const next = queue.then(run, run);
    queue = next.catch(() => null);
    return next;
  };
  // What waits for an answer: a second click asks its receiver nothing.
  const waiting = new Set<string>();

  /** The two creatures `user` may hand `data` over between, or why not. */
  async function parties(data: HandOver, user: User): Promise<{from: Actor; to: Actor; reason?: undefined} | {reason: string}> {
    const [from, to] = await Promise.all([fromUuid(String(data.from)), fromUuid(String(data.to))]) as Array<(Actor & {documentName?: string}) | null>;
    if ( (from?.documentName !== "Actor") || (to?.documentName !== "Actor") || (from.uuid === to.uuid) ) return {reason: "Gone"};
    const acting = (data.op === "give") ? from : to;
    if ( !acting.testUserPermission(user, "OWNER") ) return {reason: "NotYours"};
    if ( deadCreature(acting) || INCAPACITATING.some(status => new Set(acting.statuses ?? []).has(status)) ) return {reason: "CannotAct"};
    const feet = feetBetween(acting, (acting === from) ? to : from, game.scenes.get(String(user.viewedScene)));
    if ( data.op === "give" ) {
      if ( !partyMembers([to] as never).length && !to.testUserPermission(user, "OWNER") ) return {reason: "NotYours"};
      return ((feet ?? 0) > REACH) ? {reason: "TooFar"} : {from, to};
    }
    if ( !canBeSearched(from) ) return {reason: "NotOpen"};
    return ((feet === null) || (feet > REACH)) ? {reason: "TooFar"} : {from, to};
  }

  /** What `data` gives, read from what the giver has now, or why it can't. */
  function goodsOf(data: HandOver, from: Actor, to: Actor) {
    const coins = Object.fromEntries(COIN_KEYS.map(coin => [coin, Number(data.coins?.[coin]) || 0])) as Coins;
    const paying = COIN_KEYS.some(coin => coins[coin]);
    if ( COIN_KEYS.some(coin => !Number.isSafeInteger(coins[coin]) || (coins[coin]! < 0)) || (!paying && !data.itemId) ) return {reason: "Nothing"};
    if ( paying && ((from.type !== "character") || (to.type !== "character")) ) return {reason: "NoPurse"};
    if ( COIN_KEYS.some(coin => coins[coin]! > (Number(from.system.currency?.[coin]) || 0)) ) return {reason: "TooFewCoins"};
    const item = data.itemId ? from.items.get(String(data.itemId)) : null;
    if ( data.itemId && !(item && (isObject as (item: Item) => boolean)(item)) ) return {reason: "Gone"};
    const held = (item?.type === "gear") ? (Number(item.system.quantity) || 0) : 1;
    const quantity = item ? Number(data.quantity ?? held) : 0;
    if ( item && (!Number.isInteger(quantity) || (quantity < 1) || (quantity > held)) ) return {reason: "TooFew"};
    // A stack with uses of its own or an attunement is one thing: which part would keep them?
    const split = quantity < held;
    if ( item && split && (((item as Stack).system.attunement === "attuned") || ownPools(item as never).length) ) return {reason: "WholeStack"};
    return {coins, paying, item, quantity, split, held};
  }

  /** Whether the receiver's player takes it: one who also owns the giver, or a GM, is not asked; with no player there, the GM decides. */
  async function agreed(from: Actor, to: Actor, user: User, goods: string): Promise<boolean> {
    if ( user.isGM || to.testUserPermission(user, "OWNER") ) return true;
    const owners = [...game.users].filter(each => each.active && !each.isGM && to.testUserPermission(each, "OWNER"));
    const decider = owners.find(each => each.character?.uuid === to.uuid) ?? owners[0];
    const question = {giver: from.name, receiver: to.name, goods};
    if ( !decider ) return askConsent(question);
    return ((await decider.query?.(HAND_OVER_CONSENT_QUERY, question, {timeout: ANSWER_MS}).catch(() => null)) as {ok?: boolean} | null)?.ok === true;
  }

  const move = async (item: Item, from: Actor, to: Actor) => {
    const {created} = await (receiveItem as unknown as (actor: Actor, item: Item, create: (item: Item) => Promise<Item | null>) =>
      Promise<{created: Item | null}>)(to, item, each => createItem(each, to));
    if ( !created ) throw new Error(`${item.name} could not be given from ${from.name} to ${to.name}.`);
    // Out of its creature it is an object like any other: in a chest it is listed, and taken without a check.
    if ( created.system.harvest ) await (created as Stack).update({"system.harvest": null});
  };

  const formsOf = otherForms as (item: Item) => Item[];
  const enchanted = (each: Stack) => [...(each.effects ?? [])].some(effect => effect.flags?.wildpath?.enchantment);
  /** What makes two Items the very same thing (as identified, as lasting, with the same effects). */
  const kind = (each: Item) => {
    const {name, system: {quantity: _quantity, active: _active, ...system}, flags, effects=[]} = each.toObject() as
      Item & {system: {active?: boolean}; effects?: Array<{name?: string; disabled?: boolean; system?: object}>};
    return JSON.stringify([name, system, flags?.wildpath ?? {}, effects.map(effect => [effect.name, effect.disabled, effect.system])]);
  };
  /** The receiver's own stack that `item`, some or all of a stack, can join. */
  const ownStack = (item: Item, to: Actor): Stack | undefined => {
    const plain = (each: Stack) => (each.type === "gear") && (each.system.attunement !== "attuned") && !ownPools(each as never).length && !enchanted(each);
    return plain(item as Stack) ? ([...to.items] as Stack[]).find(each => plain(each) && (kind(each) === kind(item))) : undefined;
  };
  /** Whether `own` has all the other forms of `item`, so none is lost when the last of `item` joins it. Gear is no mere form (its number counts), nor is one with uses of its own. */
  const hasForms = (own: Item, item: Item) => {
    const has = formsOf(own).map(kind);
    return formsOf(item).every(form => (form.type !== "gear") && !ownPools(form as never).length && !enchanted(form as Stack) && has.includes(kind(form)));
  };
  const joined = (own: Item, quantity: number) => ({"system.quantity": (Number(own.system.quantity) || 0) + quantity});

  /** Part of a stack: onto the receiver's own, or a new one, with a copy of its other forms (a Silver Raven's summon) first: a write that fails leaves no stack behind. */
  const copyPart = async (item: Item, quantity: number, to: Actor) => {
    const own = ownStack(item, to);
    if ( own ) return void await own.update(joined(own, quantity));
    for ( const form of formsOf(item) ) await giveItem(to, form);
    await giveItem(to, item, quantity);
  };

  async function give(data: HandOver, user: User): Promise<Answer> {
    const check = async () => {
      const found = await parties(data, user);
      if ( found.reason !== undefined ) return {reason: found.reason};
      const goods = goodsOf(data, found.from, found.to);
      if ( goods.reason !== undefined ) return {reason: goods.reason};
      if ( !user.isGM && goods.item && (unremovable as (item: Item, actor: Actor) => unknown[])(goods.item, found.from).length ) return {reason: "Unremovable"};
      // What it wears comes off first, as on its sheet: its receiver isn't asked about what can't come off now.
      const worn = !user.isGM && !!goods.item && !goods.split && (goods.item.system.active !== false);
      const donning = worn ? donningOf(goods.item, found.from, {game}) as {action: boolean; ownTurn?: boolean} | null : null;
      if ( donning && !donning.action ) return {reason: "ArmorInCombat"};
      if ( donning && !(donning.ownTurn && (found.from.canAfford?.({action: 1}) !== false)) ) return {reason: "ShieldAction"};
      return {...found, ...goods, comesOff: donning !== null};
    };
    const first = await check();
    if ( first.reason !== undefined ) return refused(first.reason);
    const key = `${first.from.uuid}:${data.itemId ?? "coins"}`;
    if ( waiting.has(key) ) return refused("Waiting");
    waiting.add(key);
    try {
      if ( !await agreed(first.from, first.to, user, goodsText(first.item, first.quantity, first.coins)) ) return refused("Declined");
      return await inTurn(async () => {
        // Its receiver took a while: everything is checked again.
        const now = await check();
        if ( now.reason !== undefined ) return refused(now.reason);
        const {from, to, item, quantity, split, held, coins, paying, comesOff} = now;
        const purse = (actor: Actor, sign: number) => [actor, {"system.currency": Object.fromEntries(COIN_KEYS.map(coin =>
          [coin, (Number(actor.system.currency?.[coin]) || 0) + (sign * coins[coin]!)]))}];
        const goods = goodsText(item, quantity, coins);
        const unpaid = comesOff ? await (payDonning as (item: unknown, actor: unknown, options: object) => Promise<string | null>)(item, from, {game}) : null;
        if ( unpaid ) return refused(unpaid);
        // The last of a stack joins the receiver's own first; then it and its forms go in one write, all or none.
        const stack = (item && !split) ? ownStack(item, to) : undefined;
        const own = (item && stack && hasForms(stack, item)) ? stack : undefined;
        const leave = (gone: Item) => from.deleteEmbeddedDocuments("Item", [gone, ...formsOf(gone)].map(({id}) => id), {wildpath: {ended: false}});
        const handed = writeInOrder([...(paying ? [purse(from, -1), purse(to, 1)] : []), ...(split ? [[item, {"system.quantity": held - quantity}]] : []),
          ...(own ? [[own, joined(own, quantity)]] : []),
          ...(item ? [() => (split ? copyPart(item, quantity, to) : own ? leave(item) : move(item, from, to))] : [])] as never);
        await handed.catch(async error => {
          if ( comesOff ) await from.spendResource("action", -1);
          throw error;
        });
        await post(format("WILDPATH.HANDOVER.Gave", {giver: from.name, receiver: to.name, goods}));
        return {ok: true};
      });
    } finally {
      waiting.delete(key);
    }
  }

  /** What of `pieces` `to` fails to harvest, by Item id: each check is rolled once, for all it takes. Null when one isn't rolled. */
  async function ruinedBy(pieces: Item[], to: Actor): Promise<Set<string> | null> {
    const totals = new Map<string, number>(), ruined = new Set<string>();
    for ( const {id, system: {harvest}} of pieces ) {
      const {dc, ...check} = harvest!, key = JSON.stringify([check.ability, check.skill, check.tool]);
      if ( !totals.has(key) ) {
        const total = await (rollCheck as (actor: Actor, check: object) => Promise<number | null>)(to, check);
        if ( total === null ) return null;
        totals.set(key, total);
      }
      if ( totals.get(key)! < dc ) ruined.add(id);
    }
    return ruined;
  }

  /** Roll what is harvested, then take: a check takes a while, so others are not held up by it. */
  async function harvest(data: HandOver, user: User): Promise<Answer> {
    const found = await parties(data, user);
    if ( found.reason !== undefined ) return refused(found.reason);
    const wanted = new Set((Array.isArray(data.itemIds) ? data.itemIds : []).map(String));
    const pieces = objectsOf(found.from).filter(item => item.system.harvest && wanted.has(item.id));
    if ( !pieces.length ) return inTurn(() => take(data, user, new Set()));
    const key = `${found.from.uuid}:harvest`;
    if ( waiting.has(key) ) return refused("Harvesting");
    waiting.add(key);
    try {
      const ruined = await ruinedBy(pieces, found.to);
      return ruined ? await inTurn(() => take(data, user, ruined)) : refused("NotRolled");
    } finally {
      waiting.delete(key);
    }
  }

  async function take(data: HandOver, user: User, ruined: Set<string>): Promise<Answer> {
    const {from, to, reason} = {from: null, to: null, reason: undefined, ...await parties(data, user)};
    if ( !from || !to ) return refused(String(reason));
    const wanted = new Set((Array.isArray(data.itemIds) ? data.itemIds : []).map(String));
    const found = objectsOf(from).filter(item => wanted.has(item.id));
    if ( !found.length ) return refused("Gone");
    const [taken, lost] = [found.filter(item => !ruined.has(item.id)), found.filter(item => ruined.has(item.id))];
    // As its Token is called: a creature in disguise stays so.
    const name = tokensOf(from, game.scenes.get(String(user.viewedScene))).find(token => !token.hidden)?.name ?? from.name;
    const [goods, spoiled] = [taken, lost].map(items => items.map(item => goodsText(item, Number(item.system.quantity) || 1, {})).join(", "));
    for ( const item of taken ) await move(item, from, to);
    if ( lost.length ) await from.deleteEmbeddedDocuments("Item", lost.map(({id}) => id));
    if ( goods ) await post(format("WILDPATH.HANDOVER.Took", {receiver: to.name, giver: name, goods}));
    if ( spoiled ) await post(format("WILDPATH.HANDOVER.Spoiled", {receiver: to.name, giver: name, goods: spoiled}));
    return {ok: true};
  }

  async function run(data: HandOver, user: User): Promise<Answer> {
    if ( data.op === "give" ) return give(data, user);
    if ( data.op === "take" ) return harvest(data, user);
    if ( data.op !== "search" ) return refused("Gone");
    const found = await parties(data, user);
    if ( found.reason !== undefined ) return refused(found.reason);
    return {ok: true, items: objectsOf(found.from).map(item => {
      const {dc: _dc, ...check} = item.system.harvest ?? {dc: 0};
      return {id: item.id, name: (shownName as (item: Item) => string)(item), ...(item.img ? {img: item.img} : {}), quantity: Number(item.system.quantity) || 1,
        ...(item.system.harvest ? {check} : {})};
    })};
  }

  return {
    /** Hand over as `data` says, on the active GM's client. */
    async request(data: HandOver): Promise<Answer> {
      const gm = game.users.activeGM;
      if ( !gm ) return refused("NoGM");
      try {
        return (gm.id === game.user.id) ? await run(data, game.user)
          : ((await gm.query?.(HAND_OVER_QUERY, data, {timeout: ANSWER_MS + 15_000})) as Answer | undefined) ?? refused("Failed");
      } catch (error) {
        logger.error("Wild Path | A hand-over failed", error);
        return refused("Failed");
      }
    },
    /** A player's request: its sender is server-attested. */
    handleQuery: async (data: HandOver, {user=null}: {user?: User | null} = {}): Promise<Answer> => {
      if ( !user || !data || (game.users.activeGM?.id !== game.user.id) ) return refused("NoGM");
      try {
        return await run(data, user);
      } catch (error) {
        logger.error("Wild Path | A hand-over failed", error);
        return refused("Failed");
      }
    },
    /** The GM's client asks whether this user's character takes something. */
    handleConsent: async (data: {giver: string; receiver: string; goods: string}, {user=null}: {user?: User | null} = {}) =>
      ({ok: !!user?.isGM && await askConsent(data)})
  };
}

/* -------------------------------------------- */

interface Globals {
  game: Game; canvas?: {scene?: Scene | null; tokens?: {controlled?: Array<{document: Token}>}};
  ui: {notifications?: {warn(text: string): void; info(text: string): void}};
  ChatMessage: {create(data: object): Promise<unknown>};
  Item: {implementation: {create(data: object, options: object): Promise<Item | null>}};
  foundry: {applications: {api: {DialogV2: {confirm(config: object): Promise<boolean | null>}}}; utils: {escapeHTML(text: string): string}};
}
const globals = () => globalThis as unknown as Globals;
const escape = (text: string) => globals().foundry.utils.escapeHTML(text);

/** What the hand-over does with this client's Foundry. */
export const handOverPorts = {
  async askConsent(data: {giver: string; receiver: string; goods: string}) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const answer = await globals().foundry.applications.api.DialogV2.confirm({classes: ["wildpath", "themed", "theme-light"],
      window: {title: localize("WILDPATH.HANDOVER.AskTitle")}, content: `<p>${escape(format("WILDPATH.HANDOVER.Ask", {giver: String(data?.giver), receiver: String(data?.receiver), goods: String(data?.goods)}))}</p>`,
      rejectClose: false,
      // Unanswered, it closes before the GM's client stops waiting: a later Yes would do nothing.
      render: (_event: Event, dialog: {close(): unknown}) => { timer ??= setTimeout(() => void dialog.close(), ANSWER_MS - 5000); }});
    clearTimeout(timer);
    return answer === true;
  },
  // As a drop on its sheet makes it: its own id when that is free.
  createItem: (item: Item, actor: Actor) => globals().Item.implementation.create(item.toObject(), {parent: actor, keepId: !actor.items.has?.(item.id)}),
  post: (text: string) => globals().ChatMessage.create({content: `<p>${escape(text)}</p>`})
};

async function ask(data: HandOver): Promise<Answer> {
  const {game, ui} = globals();
  const answer = await game.wildpath?.handOver?.(data) ?? refused("Failed");
  if ( !answer.ok ) ui.notifications?.warn(localize(`WILDPATH.HANDOVER.Refused.${answer.reason ?? "Failed"}`));
  return answer;
}

const field = (id: string, label: string, control: string) =>
  `<div class="form-group"><label for="${id}">${escape(label)}</label><div class="form-fields">${control}</div></div>`;

/** Ask what `actor` gives, and to whom, then have the GM's client hand it over. */
export async function askGive(actor: Actor) {
  const {game, canvas, ui} = globals();
  const receivers = receiversFor(actor, {actors: game.actors, scene: canvas?.scene ?? null});
  if ( !receivers.length ) return void ui.notifications?.warn(localize("WILDPATH.HANDOVER.NoOne"));
  const objects = objectsOf(actor);
  const option = (value: string, label: string) => `<option value="${escape(value)}">${escape(label)}</option>`;
  const purse = (actor.type === "character") ? COIN_KEYS.filter(coin => Number(actor.system.currency?.[coin]) > 0) : [];
  if ( !objects.length && !purse.length ) return void ui.notifications?.warn(localize("WILDPATH.HANDOVER.Refused.Nothing"));
  const held = (item: Item | undefined) => (item?.type === "gear") ? Math.max(Number(item.system.quantity) || 1, 1) : 1;
  const content = [
    field("wildpath-give-to", localize("WILDPATH.HANDOVER.To"), `<select id="wildpath-give-to" name="to" autofocus>${receivers.map(each => option(each.uuid, each.name)).join("")}</select>`),
    field("wildpath-give-item", localize("WILDPATH.HANDOVER.Item"), `<select id="wildpath-give-item" name="itemId">${option("", localize("WILDPATH.HANDOVER.NoItem"))}${
      objects.map(item => option(item.id, `${item.name}${held(item) > 1 ? ` (${held(item)})` : ""}`)).join("")}</select>`),
    field("wildpath-give-quantity", localize("WILDPATH.SHEET.Quantity"), '<input type="number" id="wildpath-give-quantity" name="quantity" value="1" min="1" step="1">'),
    ...purse.map(coin => field(`wildpath-give-${coin}`, localize(`WILDPATH.COINS.${coin}`),
      `<input type="number" id="wildpath-give-${coin}" name="${coin}" min="0" max="${Number(actor.system.currency![coin])}" step="1">`))
  ].join("");
  const form = await askForm({title: format("WILDPATH.HANDOVER.GiveTitle", {name: actor.name}), content, ok: localize("WILDPATH.HANDOVER.Give"),
    watch: element => {
      const item = element.elements.namedItem("itemId") as HTMLSelectElement;
      const quantity = element.elements.namedItem("quantity") as HTMLInputElement;
      const update = () => {
        const most = held(objects.find(each => each.id === item.value));
        quantity.max = quantity.value = String(most);
        quantity.disabled = most < 2;
      };
      item.addEventListener("change", update);
      update();
    }});
  if ( !form ) return;
  const itemId = String(form.get("itemId") ?? "") || null;
  const answer = ask({op: "give", from: actor.uuid, to: String(form.get("to")), itemId, ...(form.get("quantity") ? {quantity: Number(form.get("quantity"))} : {}),
    coins: Object.fromEntries(purse.map(coin => [coin, Number(form.get(coin)) || 0]))});
  ui.notifications?.info(localize("WILDPATH.HANDOVER.Asked"));
  await answer;
}

/** The creature this user searches with: the selected Token's, its own character, or the one it owns nearest `target`. */
function searcher(target: Actor): Actor | null {
  const {game, canvas} = globals();
  const own = [...(canvas?.scene?.tokens ?? [])].map(token => token.actor).filter((actor): actor is Actor => !!actor?.isOwner && (actor.uuid !== target.uuid));
  const selected = canvas?.tokens?.controlled?.map(token => token.document.actor).find(actor => actor?.isOwner && (actor.uuid !== target.uuid));
  const feet = (actor: Actor) => feetBetween(actor, target, canvas?.scene) ?? Infinity;
  return selected ?? own.find(actor => actor.uuid === game.user.character?.uuid) ?? own.sort((a, b) => feet(a) - feet(b))[0] ?? null;
}

/** List what the creature `target` has, and take what is ticked. */
export async function searchCreature(target: Actor, to: Actor | null = searcher(target), name = target.name) {
  const {ui} = globals();
  if ( !to ) return void ui.notifications?.warn(localize("WILDPATH.HANDOVER.Refused.NotYours"));
  const {ok, items=[]} = await ask({op: "search", from: target.uuid, to: to.uuid});
  if ( !ok ) return;
  if ( !items.length ) return void ui.notifications?.info(noticeText(format("WILDPATH.HANDOVER.Empty", {name})));
  const form = await askForm({title: format("WILDPATH.HANDOVER.SearchTitle", {name}), ok: localize("WILDPATH.HANDOVER.Take"),
    content: `<fieldset><legend>${escape(format("WILDPATH.HANDOVER.TakeFor", {name: to.name}))}</legend>${items.map(item =>
      `<label class="checkbox"><input type="checkbox" name="item" value="${escape(item.id)}"> ${escape(item.name)}${item.quantity > 1 ? ` (${item.quantity})` : ""}${
      item.check ? ` (${escape(format("WILDPATH.HANDOVER.Check", {check: (checkText as (check: object) => string)(item.check)}))})` : ""}</label>`).join("")}</fieldset>`});
  const itemIds = form?.getAll("item").map(String) ?? [];
  if ( itemIds.length ) await ask({op: "take", from: target.uuid, to: to.uuid, itemIds});
}

/** From the sheet, without the map: pick one of the creatures within `actor`'s reach that can be searched. */
export async function askSearch(actor: Actor) {
  const {canvas, ui} = globals();
  const scene = canvas?.scene;
  const near = [...(scene?.tokens ?? [])].filter(token => !token.hidden && (token.actor?.uuid !== actor.uuid) && canBeSearched(token.actor) && ((feetBetween(actor, token.actor!, scene) ?? Infinity) <= REACH));
  if ( !near.length ) return void ui.notifications?.warn(localize("WILDPATH.HANDOVER.NothingNear"));
  let token = near[0]!;
  if ( near.length > 1 ) {
    const form = await askForm({title: localize("WILDPATH.HANDOVER.Search"), ok: localize("WILDPATH.HANDOVER.Search"),
      content: field("wildpath-search", localize("WILDPATH.HANDOVER.Creature"), `<select id="wildpath-search" name="token" autofocus>${near.map(each =>
        `<option value="${escape(each.id)}">${escape(each.name ?? each.actor!.name)}</option>`).join("")}</select>`)});
    if ( !form ) return;
    token = near.find(each => each.id === form.get("token")) ?? token;
  }
  await searchCreature(token.actor!, actor, token.name ?? token.actor!.name);
}
