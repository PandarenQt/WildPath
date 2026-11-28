/**
 * Item outcomes (wave E, item-lifecycle): what an Action's item rows (`{type: "item", item, outcome}`, the pipeline's
 * `results.itemOutcomes`) do to Items, once the Action is committed, on the authority (the runtime's afterCompleted).
 * Deleting an Item cannot be rolled back, so it is a step after the transaction, as ammunition and a read scroll are.
 * - `item: "granting"`: the Item the use belongs to (owningItem), its user's own; `"held"`: what each creature the row
 *   reached holds (WildPathActor#dropHeld's set).
 * - `outcome: "destroy"`: one fewer, deleted at none (destroyOne, which a read Spell Scroll uses too); `"drop"`:
 *   unequipped and kept in the inventory (Q151 (a) default: not placed on the ground).
 * Each Item destroyed or dropped is one line in chat, seen as the Action's card is.
 */
import {chatVisibilityForMode} from "../helpers/chat-card-view-model.mjs";
import {gmNotice} from "../helpers/gm-notice.mjs";
import {normalizeRuleElementType} from "../helpers/rule-elements.mjs";

type Data = Record<string, unknown>;
interface OutcomeRule {type?: string; id?: string | null; data?: {resourceId?: unknown; resource?: unknown; id?: unknown} | null}
export interface OutcomeItem {
  id: string; name?: string; type?: string; isOwner?: boolean;
  system?: {quantity?: unknown; ruleElements?: OutcomeRule[] | null};
  flags?: {wildpath?: {grantedBy?: string | null}};
  actor?: OutcomeActor | null;
  update(data: Data): Promise<unknown>;
  delete(): Promise<unknown>;
}
export interface OutcomeActor {
  uuid?: string; name?: string; isOwner?: boolean;
  items?: Iterable<OutcomeItem> & {get?(id: string): OutcomeItem | undefined};
  deleteEmbeddedDocuments?(type: "Item", ids: string[]): Promise<unknown>;
  dropHeld?(): Promise<OutcomeItem[]>;
}
interface ItemOutcome {rowId?: string; item: string; outcome: string; target?: {uuid?: string; actorRef?: string} | string | null; source?: boolean; withPool?: boolean}
interface OutcomeEvent {
  options?: {actor?: OutcomeActor | null; action?: {id?: string; name?: string} | null; item?: {id?: string} | null;
    context?: {messageMode?: string | null}} | null;
  state?: {actionDefinition?: {label?: string} | null; results?: {itemOutcomes?: ItemOutcome[] | null} | null} | null;
  initiatorUserId?: string | null;
}
interface OutcomeGame {
  users?: Iterable<{id?: string; isGM?: boolean}>;
  i18n?: {format?(key: string, data: Data): string};
}

/** Its pools: each GrantResource's rule id and pool id (the key getGrantedResources counts identical grants by). */
function grantKeys(item: OutcomeItem) {
  return (item.system?.ruleElements ?? []).filter(rule => rule?.id && (normalizeRuleElementType(rule.type) === "GrantResource"))
    .map(rule => `${rule.id}:${String(rule.data?.resourceId ?? rule.data?.resource ?? rule.data?.id ?? rule.id).replaceAll("{item}", item.id)}`);
}

/**
 * The Actions deleted with a top-level Action when its row says `withPool`: its creature's other top-level Actions carrying
 * the same GrantResource (a weapon-staff's attack, spells, Retributive Strike: one Item in dnd5e, sibling Actions here).
 * Stated by the row, never inferred, as a stat block's "X/day each" spells share a pool too and are separate abilities.
 * shortcut: two identical such staves on one creature share one pool already, so destroying one deletes both families;
 * upgrade when weapon-staves become gear that grants its Actions.
 */
function kinOf(item: OutcomeItem) {
  const keys = new Set(grantKeys(item));
  if ( !keys.size || (item.type !== "action") || item.flags?.wildpath?.grantedBy ) return [];
  return [...(item.actor?.items ?? [])].filter(other => (other.id !== item.id) && (other.type === "action")
    && !other.flags?.wildpath?.grantedBy && grantKeys(other).some(key => keys.has(key)));
}

/** One fewer of `item`, and gone (with the Actions it brought, and its kin when `withPool`) at none. */
export async function destroyOne(item: OutcomeItem, {withPool=false}: {withPool?: boolean} = {}) {
  const left = (Number(item.system?.quantity) || 1) - 1;
  if ( left > 0 ) return item.update({"system.quantity": left});
  const kin = withPool ? kinOf(item) : [];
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

/**
 * Applies a completed Action's item outcomes (`results.itemOutcomes`). A held drop resolves its creature through its
 * target's uuid (an unlinked Token's own Actor drops its own copy); one on its user is the Action's own creature. An Item
 * or creature this client cannot update (no GM connected) is told to the GM, never skipped silently. Returns the chat lines.
 */
export async function applyItemOutcomes({options, state, initiatorUserId=null}: OutcomeEvent,
  {fromUuid, game}: {fromUuid: (uuid: string) => unknown; game: OutcomeGame}) {
  const outcomes = state?.results?.itemOutcomes ?? [];
  if ( !outcomes.length ) return [];
  const actor = options?.actor ?? null;
  const action = String(state?.actionDefinition?.label ?? options?.action?.name ?? "");
  const format = (key: string, data: Data) => game.i18n?.format?.(key, data) ?? key;
  const lines: string[] = [];
  const done = new Set<string>();
  for ( const entry of outcomes ) {
    if ( entry.item === "granting" ) {
      const item = owningItem(actor, options?.item ?? options?.action);
      if ( !item || (item.isOwner === false) ) {
        gmNotice("WILDPATH.NOTICE.ItemOutcomeFailed", {action, item: item?.name ?? action});
        continue;
      }
      // Two rows on one Item are one outcome: a use destroys its Item once.
      if ( done.has(`${entry.outcome}:${item.id}`) ) continue;
      done.add(`${entry.outcome}:${item.id}`);
      if ( entry.outcome === "destroy" ) await destroyOne(item, {withPool: entry.withPool === true});
      else await item.update({"system.active": false});
      lines.push((entry.outcome === "destroy") ? format("WILDPATH.ITEM.Destroyed", {item: item.name ?? ""})
        : format("WILDPATH.ITEM.Dropped", {name: actor?.name ?? "", item: item.name ?? ""}));
      continue;
    }
    const target = (typeof entry.target === "object") ? entry.target : null;
    const document = entry.source ? actor : await fromUuid(String(target?.uuid ?? target?.actorRef ?? "")) as {actor?: OutcomeActor} | null;
    const holder = ((document as {actor?: OutcomeActor} | null)?.actor ?? document) as OutcomeActor | null;
    if ( !holder?.dropHeld || (holder.isOwner === false) ) {
      gmNotice("WILDPATH.NOTICE.ItemOutcomeFailed", {action, item: action});
      continue;
    }
    if ( done.has(`drop:${holder.uuid}`) ) continue;
    done.add(`drop:${holder.uuid}`);
    const dropped = await holder.dropHeld();
    if ( dropped.length ) lines.push(format("WILDPATH.ITEM.Dropped", {name: holder.name ?? "", item: dropped.map(item => item.name).join(", ")}));
  }
  await postLines(lines, {options: options ?? null, initiatorUserId}, game);
  return lines;
}

/** The chat lines of an Action's item work, spoken by its user and seen as its card is. */
async function postLines(lines: string[], {options, initiatorUserId=null}: OutcomeEvent, game: OutcomeGame) {
  if ( !lines.length ) return;
  const gmUserIds = [...(game.users ?? [])].flatMap(user => ((user.isGM && user.id) ? [user.id] : []));
  const {whisper, blind} = chatVisibilityForMode(options?.context?.messageMode ?? null, {initiatorUserId, gmUserIds});
  const escape = (globalThis as {foundry?: {utils?: {escapeHTML?(value: string): string}}}).foundry?.utils?.escapeHTML ?? ((value: string) => value);
  await (globalThis as {ChatMessage?: {create?(data: Data): Promise<unknown>}}).ChatMessage?.create?.({speaker: {alias: options?.actor?.name ?? ""},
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
  const lines = [game.i18n?.format?.("WILDPATH.ITEM.Destroyed", {item: item.name ?? ""}) ?? "WILDPATH.ITEM.Destroyed"];
  await postLines(lines, event, game);
  return lines;
}
