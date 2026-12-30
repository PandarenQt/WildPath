/**
 * Item outcomes (wave E, item-lifecycle): what an Action's item rows (`{type: "item", item, outcome}`, the pipeline's
 * `results.itemOutcomes`) do to Items, once the Action is committed, on the authority (the runtime's afterCompleted).
 * Deleting an Item cannot be rolled back, so it is a step after the transaction, as ammunition and a read scroll are.
 * - `item: "granting"`: the Item the use belongs to (owningItem), its user's own; `"held"`: what each creature the row
 *   reached holds (WildPathActor#dropHeld's set).
 * - `outcome: "destroy"`: one fewer, deleted at none (destroyOne, which a read Spell Scroll uses too); `"drop"`:
 *   unequipped and kept in the inventory (Q151 (a) default: not placed on the ground); `"wear"` (a held row's
 *   `wear: {armor?, weapon?}`): one more -1 on the nonmagical armor it wears or weapon it holds, gone at its limit (wearDown);
 *   a held row's `"take"`: the Action's user has it now, `"give"`: the creature reached has the granting Item now, one of a
 *   stack (`handItem`, the runtime's); a granting row's `"recharge"`: its pools regain the row's rolled `amount` (rechargeOwn); `"nonmagical"`: its other
 *   Actions and its rules are gone, the Item kept (makeNonmagical); `"stage"`: it moves to another of its stages (item-stages.mjs).
 * Each Item destroyed, dropped, worn down, recharged, made nonmagical or grown is one line in chat, seen as the Action's card is.
 */
import {chatVisibilityForMode} from "../helpers/chat-card-view-model.mjs";
import {gmNotice} from "../helpers/gm-notice.mjs";
import {shownName, unremovable} from "../helpers/effect-sources.mjs";
import {isUnnamed} from "../helpers/entity-refs.mjs";
import {itemStage, nextStage} from "../helpers/item-stages.mjs";
import {normalizeRuleElementType} from "../helpers/rule-elements.mjs";
import {magicalItem} from "../helpers/action-definitions.mjs";
import {weaponForms, weaponUsed} from "../helpers/combat-statistics.mjs";
import {normalizeTargetRef} from "../helpers/target-contexts.mjs";
import {creatureToken} from "./foundry-v14-creature-tokens.mjs";

type Data = Record<string, unknown>;
interface OutcomeRule {type?: string; id?: string | null; data?: {resourceId?: unknown; resource?: unknown; id?: unknown; armor?: unknown;
  value?: unknown; domains?: unknown} | null}
interface OutcomeEffect {id?: string; flags?: {wildpath?: {wear?: {penalty?: unknown}}}; update(data: Data): Promise<unknown>; delete(): Promise<unknown>}
/** An Action gear carries with it (`flags.wildpath.grantedActions`), as Item data. */
type CarriedAction = Pick<OutcomeItem, "system">;
export interface OutcomeItem {
  id: string; name?: string; type?: string; isOwner?: boolean;
  system?: {quantity?: unknown; ruleElements?: OutcomeRule[] | null; active?: unknown; armor?: unknown; rarity?: unknown; attunement?: unknown;
    stages?: string[] | null; identified?: boolean;
    definition?: {attack?: {weapon?: {category?: unknown} | null} | null; tags?: string[] | null} | null};
  flags?: {wildpath?: {price?: unknown; grantedBy?: string | null; grantedByEffect?: string | null; source?: {id?: string | null} | null;
    grantedActions?: CarriedAction[] | null}};
  actor?: OutcomeActor | null;
  effects?: Iterable<OutcomeEffect>;
  createEmbeddedDocuments?(type: "ActiveEffect", data: Data[]): Promise<unknown>;
  update(data: Data): Promise<unknown>;
  delete(): Promise<unknown>;
}
/** A wear row's limits: the AC its armor is gone at, the penalty its weapon is gone at (`struck`: the one its Trigger's attack used). */
interface Wear {armor?: number; weapon?: number; struck?: boolean}
export interface OutcomeActor {
  uuid?: string; name?: string; isOwner?: boolean;
  items?: Iterable<OutcomeItem> & {get?(id: string): OutcomeItem | undefined};
  deleteEmbeddedDocuments?(type: "Item", ids: string[]): Promise<unknown>;
  type?: string;
  heldItems?(): OutcomeItem[];
  dropHeld?(): Promise<OutcomeItem[]>;
  system?: {pools?: {id?: string; value?: unknown; max?: unknown}[] | null};
  updatePools?(values: Record<string, number>): Promise<unknown>;
}
interface ItemOutcome {rowId?: string; item: string; outcome: string; target?: {uuid?: string; actorRef?: string} | string | null; source?: boolean;
  withPool?: boolean; wear?: Wear; amount?: number; keepAttack?: boolean;
  stage?: {change?: number; set?: number}}
interface OutcomeEvent {
  options?: {actor?: OutcomeActor | null; action?: {id?: string; name?: string} | null; item?: {id?: string} | null;
    context?: {messageMode?: string | null}} | null;
  state?: {actionDefinition?: {label?: string} | null; results?: {itemOutcomes?: ItemOutcome[] | null} | null;
    sourceEvent?: {tags?: string[] | null} | null; mutationPlans?: {type?: string; payerRef?: unknown; plan?: {payments?: {resourceId?: unknown; amount?: unknown}[]} | null}[] | null} | null;
  initiatorUserId?: string | null;
}
interface OutcomeGame {
  users?: Iterable<{id?: string; isGM?: boolean}>;
  i18n?: {format?(key: string, data: Data): string; localize?(key: string): string};
}

/** Its GrantResource rules and the pool id each grants. */
function grants(item: OutcomeItem) {
  return (item.system?.ruleElements ?? []).filter(rule => rule?.id && (normalizeRuleElementType(rule.type) === "GrantResource"))
    .map(rule => ({rule, pool: String(rule.data?.resourceId ?? rule.data?.resource ?? rule.data?.id ?? rule.id).replaceAll("{item}", item.id)}));
}

/** Its pools: each GrantResource's rule id and pool id (the key getGrantedResources counts identical grants by). */
function grantKeys(item: OutcomeItem) {
  return grants(item).map(({rule, pool}) => `${rule.id}:${pool}`);
}

/** The Actions an Item brought (`flags.wildpath.grantedBy`: a wand's spells, a ring's Wish). */
function grantedBy(item: OutcomeItem) {
  return [...(item.actor?.items ?? [])].filter(other => other.flags?.wildpath?.grantedBy === item.id);
}

/** The ids of its pools: those its own rules grant (a weapon-staff's) and those of the Actions it brought (gear's). */
export function ownPools(item: OutcomeItem) {
  return [...new Set([item, ...grantedBy(item)].flatMap(entry => grants(entry).map(({pool}) => pool)))];
}

/**
 * Its pools (ownPools) regain `amount`, each up to its maximum. Written through WildPathActor#updatePools, as a turn's
 * refills are. Returns what that did as a resource mutation plan (poolChanges reads it for `pool.changed`), null without
 * a pool. The pools that paid for this very use (`paid`: a once-a-day pool spent to refill the charges) regain nothing
 * while it has another.
 */
export async function rechargeOwn(item: OutcomeItem, amount: number, paid: readonly unknown[] = []) {
  const actor = item.actor;
  const own = ownPools(item);
  const unpaid = own.filter(pool => !paid.includes(pool));
  const ids = new Set(unpaid.length ? unpaid : own);
  const regained = Math.max(Math.trunc(amount) || 0, 0);
  const payments = (actor?.system?.pools ?? []).flatMap((pool, index) => {
    const from = Number(pool.value) || 0;
    return (pool.id && ids.has(pool.id)) ? [{resourceId: pool.id, path: `system.pools.${index}.value`, from, amount: 0,
      to: Math.min(from + regained, Number(pool.max) || 0)}] : [];
  });
  if ( !payments.length ) return null;
  await actor?.updatePools?.(Object.fromEntries(payments.map(({resourceId, to}) => [resourceId, to])));
  return {ok: true, payments, restores: payments.map(({resourceId}) => ({resourceId, amount: regained}))};
}

/**
 * The Item kept as a nonmagical object: it, the Actions it brought and its pool's kin (kinOf) are deleted, except gear
 * and the family's weapon modes (with their weaponKin), which lose their rules and `magical` tag ("becomes a nonmagical
 * Quarterstaff"); gear keeps no grants, and of the Actions it carries only its weapon attacks, so it brings no magic
 * again. A kept Item loses its compendium link, so Refresh items does not bring the magic back. `keepAttack` keeps its `attack` and `damage` Modifiers and its `magical` tag ("retains its +2 bonus to attack rolls and damage rolls but loses all other properties").
 * shortcut: gear's kept weapon attack is not among its grants, so it is lost once the gear changes hands; upgrade when
 * gear can grant an Action it carries itself.
 */
export async function makeNonmagical(item: OutcomeItem, {keepAttack=false}: {keepAttack?: boolean} = {}) {
  // Modes come from the whole family, not from `item`: any carrier of the pool's Trigger may answer (a staff's Fireball).
  const family = [item, ...kinOf(item), ...grantedBy(item)];
  const weapons = family.filter(entry => entry.system?.definition?.attack?.weapon?.category && !entry.flags?.wildpath?.grantedByEffect);
  const modes = [...new Set([...((item.type === "gear") ? [item] : []), ...weapons, ...weapons.flatMap(weaponKin)])];
  const kept = new Set(modes.map(entry => entry.id));
  const doomed = family.filter(other => !kept.has(other.id)).map(other => other.id);
  if ( doomed.length ) await item.actor?.deleteEmbeddedDocuments?.("Item", [...new Set(doomed)]);
  const bonus = (rule: OutcomeRule) => (normalizeRuleElementType(rule?.type) === "Modifier") && Array.isArray(rule.data?.domains)
    && rule.data.domains.length && rule.data.domains.every(domain => ["attack", "damage"].includes(String(domain)));
  const mundaneRules = (system: OutcomeItem["system"]) => (keepAttack ? (system?.ruleElements ?? []).filter(bonus) : []);
  const mundaneTags = (system: OutcomeItem["system"]) => {
    const tags = system?.definition?.tags;
    return (!keepAttack && Array.isArray(tags)) ? tags.filter(tag => tag !== "magical") : null;
  };
  // The attacks gear carries are made anew on its next holder, so they lose their magic as those on this one do.
  const mundaneAttacks = (carried: readonly CarriedAction[]) => carried.filter(({system}) => system?.definition?.attack?.weapon?.category).map(action => {
    const tags = mundaneTags(action.system);
    return {...action, system: {...action.system, ruleElements: mundaneRules(action.system),
      definition: {...action.system?.definition, ...(tags ? {tags} : {})}}};
  });
  for ( const entry of modes ) {
    const tags = mundaneTags(entry.system);
    const carried = entry.flags?.wildpath?.grantedActions;
    await entry.update({"system.ruleElements": mundaneRules(entry.system), "_stats.compendiumSource": null, ...(tags ? {"system.definition.tags": tags} : {}),
      ...((entry.type === "gear") ? {"flags.wildpath.grants": [], ...(carried?.length ? {"flags.wildpath.grantedActions": mundaneAttacks(carried)} : {})} : {})});
  }
}

/**
 * The Actions deleted with a top-level Action when its row says `withPool`: its creature's other top-level Actions carrying
 * the same GrantResource (a weapon-staff's attack, spells, Retributive Strike: one Item in dnd5e, sibling Actions here).
 * Stated by the row, never inferred, as a stat block's "X/day each" spells share a pool too and are separate abilities.
 * shortcut: two identical such staves on one creature share one pool already, so destroying one deletes both families;
 * upgrade when weapon-staves become gear that grants its Actions.
 */
export function kinOf(item: OutcomeItem) {
  const keys = new Set(grantKeys(item));
  if ( !keys.size || (item.type !== "action") || item.flags?.wildpath?.grantedBy ) return [];
  return [...(item.actor?.items ?? [])].filter(other => (other.id !== item.id) && (other.type === "action")
    && !other.flags?.wildpath?.grantedBy && grantKeys(other).some(key => keys.has(key)));
}

/** A stat block's or converted weapon's other modes (weaponForms), not those of a second such weapon. */
export const weaponKin = (item: OutcomeItem) => weaponForms(item, item.actor?.items).slice(1) as OutcomeItem[];

/** One fewer of `item`, and gone (with the Actions it brought, its kin when `withPool`, and `kin`) at none. */
export async function destroyOne(item: OutcomeItem, {withPool=false, kin: also=[]}: {withPool?: boolean; kin?: OutcomeItem[]} = {}) {
  const left = (Number(item.system?.quantity) || 1) - 1;
  if ( left > 0 ) return item.update({"system.quantity": left});
  const kin = [...(withPool ? kinOf(item) : []), ...also];
  if ( kin.length && item.actor?.deleteEmbeddedDocuments ) return item.actor.deleteEmbeddedDocuments("Item", [item.id, ...kin.map(other => other.id)]);
  return item.delete();
}

/**
 * The Item a use belongs to: from `start` (the Item it ran for, else its Action Item), up its `flags.wildpath.grantedBy`
 * to the first gear (a wand's Fireball: the wand). A top-level Action is its own; a chain ending at a class, species or
 * feature with no gear above it is none, so a homebrew row never deletes a class. A cycle ends the walk.
 */
export function owningItem(actor: OutcomeActor | null | undefined, start: {id?: string} | null | undefined) {
  let item = start?.id ? (actor?.items?.get?.(start.id) ?? null) : null;
  const seen = new Set<string>();
  while ( item && !seen.has(item.id) ) {
    if ( item.type === "gear" ) return item;
    seen.add(item.id);
    const parent = item.flags?.wildpath?.grantedBy;
    if ( !parent ) return ((seen.size === 1) && (item.type === "action")) ? item : null;
    item = actor?.items?.get?.(parent) ?? null;
  }
  return null;
}

/** An effect a Trigger ran for, or that carried a reaction: where it came from. */
interface CarrierEffect {id?: string; origin?: string | null; flags?: {wildpath?: {conditionEffect?: {originRef?: string | null;
  metadata?: {fromItem?: string | null} | null} | null}}}

/**
 * The Item of `actor` or effect on it a use ran for: the run's own (`options.item`), its Action Item, or, for a reaction
 * (its Trigger's id, `reaction:<Token id>:<carrier id>:...`: the reaction provider's), the Item its Trigger is on, else
 * the effect it is on (`<effect id>-<rule id>`); one on another Item naming an Action of its creature is that Action's.
 */
function useCarrier(actor: OutcomeActor | null, options: {item?: {id?: string} | null; action?: {id?: string} | null} | null | undefined,
  state: Data | null | undefined): {id?: string} | null {
  if ( options?.item || options?.action ) return options.item ?? (weaponUsed as (actor: unknown, used: unknown) => {id?: string} | null)(actor, options.action) ?? null;
  const id = /^reaction:[^:]*:([^:]+):/.exec(String((state?.metadata as Data | undefined)?.triggerId ?? ""))?.[1];
  if ( !id ) return null;
  const actionId = (state?.actionDefinition as {id?: string} | undefined)?.id;
  const runs = (item: OutcomeItem | null | undefined) => (item?.type === "action") && ((item.system?.definition as {id?: string} | undefined)?.id === actionId);
  const item = actor?.items?.get?.(id) ?? null;
  const named = runs(item) ? item : [...(actor?.items ?? [])].find(runs);
  return named ?? item ?? [...((actor as {effects?: Iterable<CarrierEffect>} | null)?.effects ?? [])].find(effect => id.startsWith(`${effect.id}-`)) ?? null;
}

/**
 * The granting Item of a use (owningItem) and, for one an effect carries, the Item that effect came from: its origin (the
 * Action Item that applied it), else the gear a row ending with it names (`metadata.fromItem`), its giver's as it may be.
 */
async function grantingItem(actor: OutcomeActor | null, carrier: ({id?: string} & CarrierEffect) | null, fromUuid: (uuid: string) => Promise<unknown> | unknown) {
  const own = owningItem(actor, carrier);
  const flag = carrier?.flags?.wildpath?.conditionEffect;
  if ( own || !flag ) return own;
  for ( const ref of [flag.originRef ?? carrier?.origin, flag.metadata?.fromItem] ) {
    const start = (ref ? await fromUuid(String(ref).replace(/^uuid:/, "")) : null) as OutcomeItem | null;
    const item = owningItem(start?.actor, start);
    if ( item ) return item;
  }
  return null;
}

/** The AC an armor's table lists: the constants of its ArmorClass value (Leather's 11 of 11 + Agility); null when none. */
export function armorBaseAC(item: OutcomeItem): number | null {
  const rule = (item.system?.ruleElements ?? []).find(entry => (normalizeRuleElementType(entry?.type) === "ArmorClass") && entry.data?.armor);
  const base = (value: unknown): number => {
    if ( typeof value === "number" ) return value;
    const expression = value as {type?: string; value?: unknown; terms?: unknown[]} | null;
    if ( expression?.type === "constant" ) return Number(expression.value) || 0;
    return (expression?.type === "add") ? (expression.terms ?? []).reduce((sum: number, term) => sum + base(term), 0) : 0;
  };
  return rule ? base(rule.data?.value) : null;
}

/**
 * What a wear row wears down on a creature: the nonmagical body armor it wears (`wear.armor`), else the nonmagical
 * manufactured weapon it holds (`wear.weapon`: equipped gear whose Actions attack, or a stat block's weapon Action).
 * Magical as a "nonmagical" choice judges it (magicalItem), or a magic item's rarity. A Shield is not worn down: its +2
 * has no AC to fall to.
 * shortcut: its user does not choose between armor and weapon (armor first), and whether it is metal is not known (gear
 * has no material), so the Rust Monster corrodes leather too; upgrade with a choice prompt and a material field.
 * With `wear.struck` only the weapon the attack its Trigger answers was made with (Corrosive Form): the `item:<id>` tags of
 * that event (attackEventTags), `eventTags`. A magic or natural one then wears nothing else.
 */
export function wornDownItem(holder: OutcomeActor, wear: Wear, eventTags: readonly string[] = []): {item: OutcomeItem; kind: "armor" | "weapon"} | null {
  const items = [...(holder.items ?? [])];
  // An attack an Item binding gives (grantedBy and grantedByEffect) does not make its Item a weapon (infused armor).
  const attacks = items.filter(item => (item.type === "action") && item.system?.definition?.attack?.weapon
    && !(item.flags?.wildpath?.grantedBy && item.flags.wildpath.grantedByEffect));
  const magical = (item: OutcomeItem) => Boolean(item.system?.rarity)
    || magicalItem(item.id, {items, attacks, actor: holder, key: null});
  const armor = wear.armor ? items.find(item => (item.type === "gear") && (item.system?.active === true)
    && ["light", "medium", "heavy"].includes(String(item.system?.armor)) && (armorBaseAC(item) !== null) && !magical(item)) : null;
  if ( armor ) return {item: armor, kind: "armor"};
  const weapons = attacks.filter(action => action.system?.definition?.attack?.weapon?.category)
    .map(action => items.find(item => item.id === (action.flags?.wildpath?.grantedBy ?? action.id)));
  const weapon = wear.weapon ? weapons.find(item => item && (!wear.struck || eventTags.includes(`item:${item.id}`)) && ((item.type === "gear") ? (item.system?.active === true)
    : (item.system?.active !== false)) && !magical(item)) : null;
  return weapon ? {item: weapon, kind: "weapon"} : null;
}

/**
 * A wear effect's rules: `penalty` off the AC its armor offers, or off its weapon's attack rolls (`weapon:{{host}}`, and
 * each of its other modes, `kin`).
 */
export function wearRules(kind: "armor" | "weapon", penalty: number, kin: OutcomeItem[] = []) {
  return [{schemaVersion: 1, id: "wear", type: "Modifier", data: {domains: [(kind === "armor") ? "defense.ac" : "attack"],
    modifierType: "untyped", value: -penalty}, ...((kind === "weapon")
    ? {predicate: {tagsAny: ["weapon:{{host}}", ...kin.map(other => `weapon:${other.id}`)]}} : {})}];
}

/**
 * One more -1 on what a wear row wears down on `holder` (wornDownItem): a transferred effect on that Item
 * (`flags.wildpath.wear.penalty`), counting while it is equipped, or the Item destroyed once its armor's AC falls to
 * `wear.armor` or its weapon's penalty reaches `wear.weapon`. Deleting the effect removes the penalty (Mending). The chat
 * line, or null when it holds nothing to wear down.
 */
export async function wearDown(holder: OutcomeActor, wear: Wear, format: (key: string, data: Data) => string, eventTags: readonly string[] = []) {
  const found = wornDownItem(holder, wear, eventTags);
  if ( !found ) return null;
  const {item, kind} = found;
  const kin = (kind === "weapon") ? weaponKin(item) : [];
  const effect = [...(item.effects ?? [])].find(entry => entry.flags?.wildpath?.wear);
  const penalty = (Number(effect?.flags?.wildpath?.wear?.penalty) || 0) + 1;
  if ( (kind === "armor") ? ((armorBaseAC(item) ?? 0) - penalty <= Number(wear.armor)) : (penalty >= Number(wear.weapon)) ) {
    // One of a stack goes; the rest are not worn.
    if ( effect && ((Number(item.system?.quantity) || 1) > 1) ) await effect.delete();
    await destroyOne(item, {kin});
    return format("WILDPATH.ITEM.Destroyed", {item: shownName(item)});
  }
  const name = format("WILDPATH.ITEM.WornEffect", {penalty});
  if ( effect ) await effect.update({name, "system.ruleElements": wearRules(kind, penalty, kin), "flags.wildpath.wear.penalty": penalty});
  else await item.createEmbeddedDocuments?.("ActiveEffect", [{name, type: "effect", transfer: true,
    system: {ruleElements: wearRules(kind, penalty, kin)}, flags: {wildpath: {wear: {penalty}}}}]);
  return format("WILDPATH.ITEM.WornDown", {name: holder.name ?? "", item: shownName(item), penalty});
}

type HandItem = (item: OutcomeItem, to: OutcomeActor, options?: {one?: boolean}) => Promise<unknown>;

/**
 * What `holder` holds goes to `taker`, each Item with its other forms: those taken, and those let go instead, as a stat
 * block's own weapons fit nobody else (objectsOf). What holds itself to its bearer (`Unremovable`) stays.
 */
async function takeHeld(holder: OutcomeActor, taker: OutcomeActor, handItem: HandItem) {
  const taken: OutcomeItem[] = [], dropped: OutcomeItem[] = [];
  const held = (holder.heldItems?.() ?? []).filter(item => !(unremovable as (item: unknown, actor: unknown) => unknown[])(item, holder).length);
  for ( const item of held.filter((entry, index, all) => !weaponForms(entry, all).slice(1).some(form => all.indexOf(form as OutcomeItem) < index)) ) {
    // A form that went with one before it.
    if ( ![...(holder.items ?? [])].some(({id}) => id === item.id) ) continue;
    const own = (holder.type === "npc") && (item.type === "action") && !Number.isFinite(Number(item.flags?.wildpath?.price ?? NaN));
    if ( !own && await handItem(item, taker) ) taken.push(item);
    else {
      await item.update({"system.active": false});
      dropped.push(item);
    }
  }
  return {taken, dropped};
}

/** `creature`'s name in these lines: "A creature" where everyone reads them and its Token isUnnamed. */
export function nameIn(options: OutcomeEvent["options"], creature: OutcomeActor | null | undefined, game: OutcomeGame) {
  const {whisper} = chatVisibilityForMode(options?.context?.messageMode ?? null, {gmUserIds: ["gm"]});
  const token = whisper.length ? null : creatureToken(creature as never) as {hidden?: boolean; unseen?: boolean} | null;
  return isUnnamed(token) ? game.i18n?.localize?.("WILDPATH.REACTIONS.Event.Someone") ?? "" : creature?.name ?? "";
}

/**
 * Applies a completed Action's item outcomes (`results.itemOutcomes`). A held drop resolves its creature through its
 * target's uuid (an unlinked Token's own Actor drops its own copy); one on its user is the Action's own creature. An Item
 * or creature this client cannot update (no GM connected) is told to the GM, never skipped silently. Returns the chat lines.
 * `handItem` moves an Item to another creature (applications/hand-over.mjs), null when it can't. `recharged` is given what each recharge row did to its creature's pools (rechargeOwn's plan), for its `pool.changed`.
 */
export async function applyItemOutcomes({options, state, initiatorUserId=null}: OutcomeEvent,
  {fromUuid, game, recharged=[], handItem=async () => null}: {fromUuid: (uuid: string) => unknown; game: OutcomeGame; recharged?: unknown[]; handItem?: HandItem}) {
  const outcomes = state?.results?.itemOutcomes ?? [];
  if ( !outcomes.length ) return [];
  const actor = options?.actor ?? null;
  const action = String(state?.actionDefinition?.label ?? options?.action?.name ?? "");
  const format = (key: string, data: Data) => game.i18n?.format?.(key, data) ?? key;
  const lines: string[] = [];
  const done = new Set<string>();
  // The creature a row reached.
  const reached = async ({target: ref, source}: ItemOutcome) => {
    const target = (typeof ref === "object") ? ref : null;
    // An Action with no attack or save lists its target as the candidate wrapping it (Corrosive Form).
    const uuid = target && (normalizeTargetRef(target).uuid ?? target.actorRef);
    const document = source ? actor : await fromUuid(String(uuid ?? "")) as {actor?: OutcomeActor} | null;
    return ((document as {actor?: OutcomeActor} | null)?.actor ?? document) as OutcomeActor | null;
  };
  for ( const entry of outcomes ) {
    if ( entry.item === "granting" ) {
      const item = await grantingItem(actor, useCarrier(actor, options, state), fromUuid);
      if ( !item || (item.isOwner === false) ) {
        gmNotice("WILDPATH.NOTICE.ItemOutcomeFailed", {action, item: item?.name ?? action});
        continue;
      }
      if ( entry.outcome === "stage" ) {
        const stages = item.system?.stages ?? [];
        if ( !stages.length || !entry.stage ) {
          gmNotice("WILDPATH.NOTICE.ItemOutcomeFailed", {action, item: item.name ?? action});
          continue;
        }
        const now = itemStage(item), next = nextStage(entry.stage, now, stages.length);
        if ( next === now ) continue;
        await item.update({"system.stage": next});
        // A stage's name would say what an unidentified object is.
        if ( item.system?.identified !== false ) lines.push(format("WILDPATH.ITEM.Stage", {item: shownName(item), stage: stages[next - 1]}));
        continue;
      }
      // Two rows on one Item are one outcome: a use destroys its Item once.
      if ( done.has(`${entry.outcome}:${item.id}`) ) continue;
      done.add(`${entry.outcome}:${item.id}`);
      if ( entry.outcome === "give" ) {
        const receiver = await reached(entry);
        if ( receiver && (receiver.uuid === actor?.uuid) ) continue;
        const name = shownName(item);
        if ( receiver && (receiver.isOwner !== false) && await handItem(item, receiver, {one: true}) ) {
          lines.push(format("WILDPATH.ITEM.Given", {name: nameIn(options, receiver, game), item: name}));
        } else gmNotice("WILDPATH.NOTICE.ItemOutcomeFailed", {action, item: name});
        continue;
      }
      if ( entry.outcome === "destroy" ) await destroyOne(item, {withPool: entry.withPool === true});
      else if ( entry.outcome === "recharge" ) {
        const paid = (state?.mutationPlans ?? []).filter(plan => (plan.type === "resourcePayment") && !plan.payerRef)
          .flatMap(plan => plan.plan?.payments ?? []).filter(payment => Number(payment.amount) > 0).map(payment => payment.resourceId);
        const plan = await rechargeOwn(item, Number(entry.amount) || 0, paid);
        if ( plan ) recharged.push(plan);
      }
      else if ( entry.outcome === "nonmagical" ) await makeNonmagical(item, {keepAttack: entry.keepAttack === true});
      else await item.update({"system.active": false});
      const key = ({destroy: "Destroyed", recharge: "Recharged", nonmagical: "Nonmagical"} as Record<string, string>)[entry.outcome] ?? "Dropped";
      lines.push(format(`WILDPATH.ITEM.${key}`, {name: nameIn(options, actor, game), item: shownName(item), amount: Number(entry.amount) || 0}));
      continue;
    }
    const holder = await reached(entry);
    if ( !holder || !(entry.wear ? holder.items : holder.dropHeld) || (holder.isOwner === false) ) {
      gmNotice("WILDPATH.NOTICE.ItemOutcomeFailed", {action, item: action});
      continue;
    }
    if ( entry.wear ) {
      const line = await wearDown(holder, entry.wear,
        (key, data) => format(key, ("name" in data) ? {...data, name: nameIn(options, holder, game)} : data), state?.sourceEvent?.tags ?? []);
      if ( line ) lines.push(line);
      continue;
    }
    if ( entry.outcome === "take" ) {
      if ( holder.uuid === actor?.uuid ) continue;
      if ( !actor || (actor.isOwner === false) ) {
        gmNotice("WILDPATH.NOTICE.ItemOutcomeFailed", {action, item: action});
        continue;
      }
      const {taken, dropped} = await takeHeld(holder, actor, handItem);
      const name = nameIn(options, holder, game);
      const names = (items: OutcomeItem[]) => items.map(shownName).join(", ");
      if ( taken.length ) lines.push(format("WILDPATH.ITEM.Taken", {taker: nameIn(options, actor, game), name, item: names(taken)}));
      if ( dropped.length ) lines.push(format("WILDPATH.ITEM.Dropped", {name, item: names(dropped)}));
      continue;
    }
    if ( !holder.dropHeld || done.has(`drop:${holder.uuid}`) ) continue;
    done.add(`drop:${holder.uuid}`);
    // A weapon's several attacks (Javelin, Javelin (Thrown)) are one weapon let go.
    const dropped = (await holder.dropHeld()).filter((item, index, all) => !weaponForms(item, all).slice(1).some(form => all.indexOf(form) < index));
    if ( dropped.length ) lines.push(format("WILDPATH.ITEM.Dropped", {name: nameIn(options, holder, game), item: dropped.map(shownName).join(", ")}));
  }
  await postLines(lines, {options: options ?? null, initiatorUserId}, game);
  return lines;
}

/** The chat lines of an Action's item work, spoken by its user and seen as its card is. */
export async function postLines(lines: string[], {options, initiatorUserId=null}: OutcomeEvent, game: OutcomeGame) {
  if ( !lines.length ) return;
  const gmUserIds = [...(game.users ?? [])].flatMap(user => ((user.isGM && user.id) ? [user.id] : []));
  const {whisper, blind} = chatVisibilityForMode(options?.context?.messageMode ?? null, {initiatorUserId, gmUserIds});
  const escape = (globalThis as {foundry?: {utils?: {escapeHTML?(value: string): string}}}).foundry?.utils?.escapeHTML ?? ((value: string) => value);
  await (globalThis as {ChatMessage?: {create?(data: Data): Promise<unknown>}}).ChatMessage?.create?.({speaker: {alias: nameIn(options, options?.actor, game)},
    content: lines.map(line => `<p>${escape(line)}</p>`).join(""), whisper: [...whisper], blind});
}

/**
 * Destroys the Item an effect came from, once its creature is free of it (a hold's `metadata.escapeItem: "destroy"`, which
 * Escape and Free carry as `check.escapeItem`: Iron Bands, "on a successful check, the item is destroyed"). `origin` is the
 * effect's origin ref, the uuid of the Action Item that applied it (`uuid:` optional), on its giver; owningItem walks up from
 * it to its gear (Throw Bands: the bands), so the Item is its giver's, not the escaper's. None to act on, or no right to,
 * is told to the GM. Returns the chat lines.
 */
export async function destroyOriginItem(origin: unknown, event: OutcomeEvent,
  {fromUuid, game}: {fromUuid: (uuid: string) => unknown; game: OutcomeGame}) {
  const ref = String(origin ?? "").replace(/^uuid:/, "");
  const start = (ref ? await fromUuid(ref) : null) as (OutcomeItem | null);
  const item = owningItem(start?.actor, start);
  const action = String(event.state?.actionDefinition?.label ?? event.options?.action?.name ?? "");
  if ( !item || (item.isOwner === false) ) {
    gmNotice("WILDPATH.NOTICE.ItemOutcomeFailed", {action, item: start?.name ?? action});
    return [];
  }
  await destroyOne(item);
  const lines = [game.i18n?.format?.("WILDPATH.ITEM.Destroyed", {item: shownName(item)}) ?? "WILDPATH.ITEM.Destroyed"];
  await postLines(lines, event, game);
  return lines;
}
