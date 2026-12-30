/**
 * Fights that begin as in Baldur's Gate 3. Everything here is judged and written by the active GM's client; with no GM
 * connected nothing happens.
 *
 * Surprise (the `suggestSurprise` setting): before the first Initiative of a fight is rolled, the GM is asked once which
 * of the combatants that notice no hostile one are Surprised (`flags.wildpath.surpriseAsked` on the Combat).
 */
import {deadCreature} from "./foundry-v14-creature-tokens.mjs";
import {sideOf} from "./foundry-v14-place-rules.mjs";
import {tokenSees} from "./foundry-v14-senses.mjs";
import {gmNotice} from "../helpers/gm-notice.mjs";

export const SURPRISE_QUERY = "wildpath.surprise";
/** As a turn's work (documents/combat.mjs): how long a roll may wait before its user is told, and at most. */
const WAIT_NOTICE_MS = 1000;
const WAIT_MS = 60_000;

interface FightActor {uuid: string; type?: string; name?: string; hasPlayerOwner?: boolean; statuses?: Set<string> | null;
  system?: {details?: {type?: string}} | null; getConditionImmunities?(giver: null, options: {giving: boolean}): string[];
  toggleCondition?(type: string): Promise<unknown>}
export interface FightToken {id: string; name?: string; hidden?: boolean; disposition?: number; parent?: FightScene | null; actor?: FightActor | null}
interface FightScene {id: string; tokens: Iterable<FightToken> & {get(id: string): FightToken | undefined}}
interface Fighter {id: string; name?: string; initiative?: number | null; hidden?: boolean; isDefeated?: boolean; actor?: FightActor | null; token?: FightToken | null}
interface FightCombat {id: string; started?: boolean; flags?: {wildpath?: {surpriseAsked?: boolean}}; combatants: Iterable<Fighter>;
  setFlag(scope: string, key: string, value: unknown): Promise<unknown>}
type GMUser = {id: string; query(name: string, data: object, options: object): Promise<unknown>};
interface FightGame {
  user?: {id: string; hasPermission?(name: string): boolean} | null; users?: {activeGM?: GMUser | null};
  combats?: Iterable<FightCombat> & {get(id: string): FightCombat | undefined};
  settings?: {get(scope: string, key: string): unknown}; i18n?: {localize(key: string): string}}
/** One line of a window's list. */
export interface FightRow {id: string; name: string; hidden: boolean}
type Notices = (viewer: FightToken, seen: FightToken) => boolean;

/** A living creature: no object, wall section or vehicle, and not dead. */
const isCreature = (actor: FightActor | null | undefined) => ["character", "npc"].includes(String(actor?.type))
  && (actor!.system?.details?.type !== "object") && !deadCreature(actor);
const sideOfToken = (token: FightToken) => sideOf(token.actor as never, token as never);

/** Whether `viewer`'s creature is aware of `seen`'s: it sees it (tokenSees), it is not Unconscious, and the GM hasn't hidden the other. */
const notices: Notices = (viewer, seen) => !seen.hidden && !viewer.actor?.statuses?.has("unconscious") && tokenSees(viewer.parent, viewer, seen);

/**
 * The fighters to suggest as Surprised: those on a side that notice none of the hostile ones, "surprised by combat
 * starting". Not one immune to it or Surprised already, and nobody where a hostile one stands on no Scene, as nothing
 * tells whether that one is noticed.
 */
export function suggestedSurprised<F extends Pick<Fighter, "actor" | "token" | "hidden" | "isDefeated">>(fighters: readonly F[], aware: Notices = notices): F[] {
  const able = fighters.filter(({actor, isDefeated}) => isCreature(actor) && !isDefeated);
  const side = ({actor, token}: F) => sideOf(actor as never, (token ?? null) as never);
  return able.filter(fighter => {
    const {actor, token} = fighter;
    if ( !token || !side(fighter) || actor!.statuses?.has("surprised")
      || actor!.getConditionImmunities?.(null, {giving: true}).includes("surprised") ) return false;
    const foes = able.filter(other => side(other) && (side(other) !== side(fighter)) && (!other.token || (other.token.parent === token.parent)));
    return (foes.length > 0) && !foes.some(foe => !foe.token || (!foe.hidden && aware(token, foe.token)));
  });
}

export function createFoundryFights({game, ask, aware=notices, logger=console}: {game: FightGame; aware?: Notices; logger?: Pick<Console, "warn">;
  ask: {surprised(rows: FightRow[]): Promise<string[] | null>}}) {
  const isActiveGM = () => Boolean(game.user?.id) && (game.users?.activeGM?.id === game.user?.id);
  const setting = (key: string) => game.settings?.get("wildpath", key);
  const legacy = () => setting("rulesVersion") === "2014";
  /** The question under way for each Combat: everyone who rolls meanwhile waits for the same one. */
  const asking = new Map<string, Promise<void>>();

  const rowOf = ({id, name, hidden, token}: Pick<Fighter, "id" | "name" | "hidden" | "token">): FightRow =>
    ({id, name: name ?? token?.name ?? "", hidden: Boolean(hidden || token?.hidden)});

  async function surprise(actors: Iterable<FightActor | null | undefined>) {
    for ( const actor of new Set(actors) ) {
      if ( !actor || actor.statuses?.has("surprised") ) continue;
      try {
        await actor.toggleCondition?.("surprised");
      } catch (error) {
        gmNotice("WILDPATH.FIGHT.SurpriseFailed", {name: actor.name ?? ""}, error, {logger});
      }
    }
  }

  async function askSurprise(combat: FightCombat) {
    const open = () => !combat.started && Boolean(game.combats?.get(combat.id));
    // 2024: Disadvantage on Initiative, so only for one still to roll it. 2014: a lost first turn, whatever it rolled.
    const matters = ({initiative}: Fighter) => legacy() || !Number.isFinite(initiative);
    const fighters = [...combat.combatants];
    // One Surprised already: the GM has judged it.
    if ( !open() || combat.flags?.wildpath?.surpriseAsked || fighters.some(({actor}) => actor?.statuses?.has("surprised")) ) return;
    const suggested = suggestedSurprised(fighters, aware).filter(matters);
    if ( !suggested.length ) return;
    await combat.setFlag("wildpath", "surpriseAsked", true);
    const chosen = await ask.surprised(suggested.map(rowOf)) ?? [];
    if ( open() ) await surprise(suggested.filter(fighter => chosen.includes(fighter.id) && matters(fighter)).map(({actor}) => actor));
  }

  function askOnce(combat: FightCombat) {
    if ( !asking.has(combat.id) ) asking.set(combat.id, askSurprise(combat)
      .catch(error => { logger.warn("Wild Path | Surprise could not be suggested", error); }).finally(() => asking.delete(combat.id)));
    return asking.get(combat.id)!;
  }

  /**
   * Before Initiative is rolled in `combat`, on the client rolling it: waits while the active GM says who is Surprised. A
   * player waiting is told nothing of why, as it could tell of a creature nobody has noticed.
   */
  async function beforeInitiative(combat: FightCombat | null | undefined) {
    const gm = game.users?.activeGM;
    if ( !combat || !gm || combat.started || (setting("suggestSurprise") !== true) ) return;
    if ( isActiveGM() ) return askOnce(combat);
    if ( !game.user?.hasPermission?.("QUERY_USER") ) return;
    const notice = setTimeout(() => (globalThis as {ui?: {notifications?: {info(text: string): void}}}).ui?.notifications
      ?.info(game.i18n?.localize("WILDPATH.FIGHT.WaitForGM") ?? ""), WAIT_NOTICE_MS);
    // A GM gone or slow to answer holds nobody's roll.
    await gm.query(SURPRISE_QUERY, {combatId: combat.id}, {timeout: WAIT_MS}).catch(() => null);
    clearTimeout(notice);
  }

  /** Another client is about to roll Initiative (SURPRISE_QUERY). */
  async function handleSurprise({combatId}: {combatId?: string} = {}) {
    if ( isActiveGM() ) await beforeInitiative(game.combats?.get(String(combatId)));
    return true;
  }

  return {beforeInitiative, handleSurprise};
}
