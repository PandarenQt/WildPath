/**
 * A hold with a body (a hold's `metadata.holder: {name?, ac, hp, img?, ruleElements?}`, validated in action-definitions'
 * hold metadata): a Net, a homebrew bola or animated chain, anything a creature escapes by destroying it. When such an
 * effect lands on a creature, the active GM makes the body an object (`objectActorData`, as a wall's sections are) and
 * puts an unlinked Token of it over the creature, flagged `holds: {effectUuid, tokenId}` (the hold, and the held
 * creature's Token) and `leavesAtDeath`. It does so as the effect is created or updated: a status condition's first
 * instance is made bare by Actor#toggleStatusEffect and gets its WildPath flags (and `holder`) in an update after, and a
 * hold enabled later gets its body then. The link is the Token flag only:
 * - the Token gone (at 0 Hit Points through the death settle step, or deleted by hand) ends the hold, and with
 *   `escapeEndsAll` the rest of its group (effectGroupKey), then deletes its Actor;
 * - the hold gone (escaped, freed, dispelled, expired) deletes its Token, which then deletes its Actor.
 * Each side finds the other gone and stops, so each runs once. A flagged Token gives no cover and holds no space
 * (liesOnCreature): it lies on its creature.
 * shortcut: the body does not follow its creature through a forced move, nor go with the held creature's Token; upgrade
 * when play needs one.
 */
import {objectActorData} from "./foundry-v14-persistent-areas.mjs";
import {creatureTokens} from "./foundry-v14-creature-tokens.mjs";
import {endsWithHold} from "../helpers/common-actions.mjs";

type Data = Record<string, unknown>;
interface Holder {name?: string; ac: number; hp: number; img?: string; ruleElements?: Data[]}
interface HoldsFlag {effectUuid: string; tokenId: string}
interface HolderToken {
  id: string; actorId?: string | null; x?: number; y?: number; width?: number; height?: number; elevation?: number;
  level?: string | null; flags?: {wildpath?: {holds?: HoldsFlag | null}}; parent?: HolderScene | null;
}
interface HolderScene {
  id?: string; active?: boolean; tokens: Iterable<HolderToken>;
  createEmbeddedDocuments(type: string, data: Data[]): Promise<unknown>;
  deleteEmbeddedDocuments(type: string, ids: string[]): Promise<unknown>;
}
interface HoldEffect {
  id?: string; uuid?: string; name?: string; disabled?: boolean; parent?: HeldActor | null;
  flags?: {wildpath?: {conditionEffect?: {sourceRef?: unknown; metadata?: {holder?: Holder; escapeEndsAll?: boolean; actionDefinitionId?: unknown}}}};
}
interface HeldActor {
  documentName?: string; isToken?: boolean; token?: HolderToken | null; effects?: Iterable<HoldEffect>;
  getDependentTokens?(options: {linked?: boolean; concreteOnly?: boolean}): HolderToken[];
  deleteEmbeddedDocuments?(type: string, ids: string[]): Promise<unknown>;
}
interface HolderActor {id: string; getTokenDocument(data: Data, options: {parent: unknown}): Promise<{toObject(): Data}>}
interface HoldersGame {
  user?: {id?: string}; users?: {activeGM?: {id?: string} | null};
  actors?: {get?(id: string): {delete?(): Promise<unknown>} | undefined};
}

const holderOf = (effect: HoldEffect) => effect.flags?.wildpath?.conditionEffect?.metadata?.holder ?? null;

export function createFoundryHolders({game, fromUuid=(globalThis as {fromUuid?: (uuid: string) => Promise<unknown>}).fromUuid}:
  {game: HoldersGame; fromUuid?: ((uuid: string) => Promise<unknown>) | undefined}) {
  const isActiveGM = () => Boolean(game.user?.id) && (game.users?.activeGM?.id === game.user?.id);
  const bodies = (effect: HoldEffect) => [...new Set((creatureTokens(effect.parent as never) as HolderToken[]).map(token => token.parent))]
    .flatMap(scene => [...(scene?.tokens ?? [])]).filter(token => token.flags?.wildpath?.holds?.effectUuid === effect.uuid);
  // A body being made: a second update of its hold arriving meanwhile makes no second one.
  const making = new Set<string>();

  /**
   * A hold with a body there and enabled (created or updated): its object Actor, and its Token over the creature (on an
   * active Scene first), once.
   */
  async function onEffectChanged(effect: HoldEffect) {
    const holder = holderOf(effect);
    if ( !holder || effect.disabled || !effect.uuid || !isActiveGM() || making.has(effect.uuid) || bodies(effect).length ) return;
    const tokens = creatureTokens(effect.parent as never) as HolderToken[];
    const held = tokens.find(token => token.parent?.active) ?? tokens[0];
    const scene = held?.parent;
    if ( !held || !scene ) return;
    const uuid = effect.uuid;
    making.add(uuid);
    try { await makeBody(effect, uuid, holder, held, scene); } finally { making.delete(uuid); }
  }

  async function makeBody(effect: HoldEffect, uuid: string, holder: Holder, held: HolderToken, scene: HolderScene) {
    const name = holder.name || effect.name || "";
    const {CONFIG} = globalThis as {CONFIG?: {Actor?: {documentClass?: {create(data: Data): Promise<HolderActor | null | undefined>}}}};
    const actor = await CONFIG?.Actor?.documentClass?.create(objectActorData(holder, name));
    if ( !actor ) return;
    const flags: {holds: HoldsFlag; leavesAtDeath: true} = {holds: {effectUuid: uuid, tokenId: held.id}, leavesAtDeath: true};
    const token = await actor.getTokenDocument({name, x: held.x, y: held.y, width: held.width ?? 1, height: held.height ?? 1,
      elevation: held.elevation ?? 0, ...(held.level ? {level: held.level} : {}), flags: {wildpath: flags}}, {parent: scene});
    await scene.createEmbeddedDocuments("Token", [token.toObject()]);
    // The hold ended while its body was being made: its deletion found no body to remove.
    if ( !(await fromUuid?.(uuid)) ) await onEffectDeleted(effect);
  }

  /** A hold with a body ended: its Token goes (onTokenDeleted then deletes its Actor). */
  async function onEffectDeleted(effect: HoldEffect) {
    if ( !holderOf(effect) || !effect.uuid || !isActiveGM() ) return;
    const byScene = new Map<HolderScene, string[]>();
    for ( const token of bodies(effect) ) if ( token.parent ) byScene.set(token.parent, [...(byScene.get(token.parent) ?? []), token.id]);
    for ( const [scene, ids] of byScene ) await scene.deleteEmbeddedDocuments("Token", ids);
  }

  /** A body's Token gone: its hold (and with `escapeEndsAll` its group) ends, and its Actor goes. */
  async function onTokenDeleted(token: HolderToken) {
    const holds = token.flags?.wildpath?.holds;
    if ( !holds || !isActiveGM() ) return;
    const effect = await fromUuid?.(holds.effectUuid) as HoldEffect | null | undefined;
    const actor = effect?.parent;
    if ( effect?.id && actor?.deleteEmbeddedDocuments ) {
      await actor.deleteEmbeddedDocuments("ActiveEffect", [effect.id, ...endsWithHold(actor.effects ?? [], effect)]);
    }
    if ( token.actorId && ![...(token.parent?.tokens ?? [])].some(other => (other.id !== token.id) && (other.actorId === token.actorId)) ) {
      await game.actors?.get?.(token.actorId)?.delete?.();
    }
  }

  return {onEffectChanged, onEffectDeleted, onTokenDeleted};
}
