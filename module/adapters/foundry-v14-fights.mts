/**
 * Fights that begin as in Baldur's Gate 3. Everything here is judged and written by the active GM's client; with no GM
 * connected nothing happens.
 *
 * Surprise (the `suggestSurprise` setting): before the first Initiative of a fight is rolled, the GM is asked once which
 * of the combatants that notice no hostile one are Surprised (`flags.wildpath.surpriseAsked` on the Combat).
 *
 * Joining (`joinFights`, `joinAlliesRadius`): once an Action completes, its user and those it was hostile to (hostileTargets)
 * join the started fight that any of them is in, with an Initiative roll (Combat#join).
 *
 * Offering (`offerFights`): a hostile Action between the two sides on a Scene with no started fight asks the GM once whether
 * one starts, with whom, and who is Surprised. The Action goes on meanwhile and stands whatever the answer.
 */
import {tokenDistance} from "./foundry-v14-auras.mjs";
import {combatantOf, deadCreature, inFight, worldTimeOf} from "./foundry-v14-creature-tokens.mjs";
import {sideOf} from "./foundry-v14-place-rules.mjs";
import {tokenSees} from "./foundry-v14-senses.mjs";
import {summonInitiative} from "./foundry-v14-summons.mjs";
import {gmNotice} from "../helpers/gm-notice.mjs";
import {mutationTargetIdentity} from "../helpers/mutation-target.mjs";
import {controllersOfToken, summonerFromToken} from "../helpers/related-creatures.mjs";
import {damagedTargetsOf} from "../resolvers/action-pipeline-resolver.mjs";

export const SURPRISE_QUERY = "wildpath.surprise";
/** As a turn's work (documents/combat.mjs): how long a roll may wait before its user is told, and at most. */
const WAIT_NOTICE_MS = 1000;
const WAIT_MS = 60_000;
/** The feet from an Action's user or target within which a creature is offered a place in the fight without noticing them. */
const NEAR = 30;
/** How long, in seconds of world time, a Scene stays quiet once the GM declined a fight there. */
const QUIET = 600;

interface FightActor {uuid: string; type?: string; name?: string; hasPlayerOwner?: boolean; statuses?: Set<string> | null;
  system?: {details?: {type?: string}} | null; getConditionImmunities?(giver: null, options: {giving: boolean}): string[];
  toggleCondition?(type: string): Promise<unknown>}
export interface FightToken {id: string; name?: string; hidden?: boolean; disposition?: number; parent?: FightScene | null; actor?: FightActor | null;
  flags?: {wildpath?: {summon?: {actionId?: string | null}}}}
interface FightScene {id: string; name?: string; tokens: Iterable<FightToken> & {get(id: string): FightToken | undefined}}
interface Fighter {id: string; name?: string; initiative?: number | null; hidden?: boolean; isDefeated?: boolean; actor?: FightActor | null; token?: FightToken | null;
  tokenId?: string | null; sceneId?: string | null; actorId?: string | null}
interface Struck {ok?: boolean; code?: string; target?: {tokenId?: string | null; target?: unknown} | null}
/** What of a completed Action's state tells whom it was hostile to. */
export interface FightState {source?: {tokenRef?: string | null; tokenId?: string | null} | null; results?: {attackResolution?: {results?: Struck[]} | null; saveResolution?: {results?: Struck[]} | null} | null;
  actionDefinition?: {healing?: unknown[]; metadata?: {sourceless?: boolean; laid?: boolean}} | null; mutationPlans?: Array<{type?: string; levels?: number; target?: Struck["target"]}>}
interface FightCombat {id: string; join(tokens: FightToken[]): Promise<unknown>; startCombat(): Promise<unknown>; activate(): Promise<unknown>; active?: boolean; scene?: {id: string} | null; started?: boolean; flags?: {wildpath?: {surpriseAsked?: boolean}}; combatants: Iterable<Fighter>;
  setFlag(scope: string, key: string, value: unknown): Promise<unknown>}
type GMUser = {id: string; query(name: string, data: object, options: object): Promise<unknown>};
interface FightGame {
  user?: {id: string; hasPermission?(name: string): boolean} | null; users?: {activeGM?: GMUser | null};
  combats?: Iterable<FightCombat> & {get(id: string): FightCombat | undefined};
  settings?: {get(scope: string, key: string): unknown}; i18n?: {localize(key: string): string}; time?: {worldTime?: number}}
/** One line of a window's list. */
export interface FightRow {id: string; name: string; hidden: boolean}
/** A fight to offer: who would be in it and who of them is Surprised, as they stood when its Action completed. */
export interface FightOffer {source: FightToken; fighters: FightToken[]; surprised: FightToken[]}
type Notices = (viewer: FightToken, seen: FightToken) => boolean;

/** A creature, dead or not: no object, wall section or vehicle. */
const isBody = (actor: FightActor | null | undefined) => ["character", "npc"].includes(String(actor?.type)) && (actor!.system?.details?.type !== "object");
const isCreature = (actor: FightActor | null | undefined) => isBody(actor) && !deadCreature(actor);
/** As a place's rules have it, a secret creature with the hostile ones (foundry-v14-hostility). */
const fightSide = (actor: FightActor | null | undefined, token: FightToken | null | undefined) =>
  sideOf(actor as never, (token ?? null) as never) ?? ((token?.disposition === -2) ? "hostile" : null);
const sideOfToken = (token: FightToken) => fightSide(token.actor, token);
const opposed = (a: FightToken, b: FightToken) => Boolean(sideOfToken(a) && sideOfToken(b)) && (sideOfToken(a) !== sideOfToken(b));

/** Whether a creature takes a turn of its own: a summon as its Action says (summonInitiative), any other does. */
function takesTurns(token: FightToken) {
  const summon = token.flags?.wildpath?.summon;
  if ( !summon ) return true;
  const {items} = ((summonerFromToken as (token: unknown) => unknown)(token) ?? {}) as {items?: Iterable<{system?: {definition?: {id?: string; summon?: {initiative?: string}}}}>};
  const spec = [...(items ?? [])].find(item => item.system?.definition?.id === summon.actionId)?.system?.definition?.summon;
  return summonInitiative(spec, token.actor as never) === "own";
}

/** Whether `viewer`'s creature is aware of `seen`'s: it sees it (tokenSees), it is not Unconscious, and the GM hasn't hidden the other. */
const notices: Notices = (viewer, seen) => !seen.hidden && !viewer.actor?.statuses?.has("unconscious") && tokenSees(viewer.parent, viewer, seen);

/**
 * The fighters to suggest as Surprised: those on a side that notice none of the hostile ones, "surprised by combat
 * starting". Not one immune to it or Surprised already, and nobody where a hostile one stands on no Scene, as nothing
 * tells whether that one is noticed.
 */
export function suggestedSurprised<F extends Pick<Fighter, "actor" | "token" | "hidden" | "isDefeated">>(fighters: readonly F[], aware: Notices = notices): F[] {
  const able = fighters.filter(({actor, isDefeated}) => isCreature(actor) && !isDefeated);
  const side = ({actor, token}: F) => fightSide(actor, token);
  return able.filter(fighter => {
    const {actor, token} = fighter;
    if ( !token || !side(fighter) || actor!.statuses?.has("surprised")
      || actor!.getConditionImmunities?.(null, {giving: true}).includes("surprised") ) return false;
    const foes = able.filter(other => side(other) && (side(other) !== side(fighter)) && (!other.token || (other.token.parent === token.parent)));
    return (foes.length > 0) && !foes.some(foe => !foe.token || (!foe.hidden && aware(token, foe.token)));
  });
}

/**
 * The Tokens a completed Action of `source`'s was hostile to: each creature it attacked (a miss too), forced to save or
 * damaged, whosever side it is on, and one of the other side it gave an effect. Healing with an effect is help. Not its own creature, nor
 * for one with no user to answer for it (`sourceless`: a fall, the GM's own damage; `laid`: a trap or glyph that springs).
 */
export function hostileTargets(state: FightState, source: FightToken): FightToken[] {
  const {attackResolution, saveResolution} = state.results ?? {};
  const definition = state.actionDefinition;
  if ( definition?.metadata?.sourceless || definition?.metadata?.laid ) return [];
  const made = (results: Struck[] | undefined) => (results ?? []).filter(({ok, code}) => (ok !== false) && (code !== "TARGET_SKIPPED")).map(({target}) => target);
  const tokenOf = (target: Struck["target"]) => source.parent?.tokens.get(String(target ? mutationTargetIdentity(target).tokenId ?? "" : ""));
  const given = definition?.healing?.length ? [] : (state.mutationPlans ?? []).filter(plan => (plan.type === "conditionEffect") && (Number(plan.levels) > 0))
    .map(({target}) => tokenOf(target)).filter(token => token && opposed(token, source));
  const struck = [...made(attackResolution?.results), ...made(saveResolution?.results), ...(damagedTargetsOf(state) as Struck["target"][])].map(tokenOf);
  return [...new Set([...struck, ...given])].filter((token): token is FightToken => Boolean(token?.actor) && (token !== source));
}

export function createFoundryFights({game, ask, aware=notices, riderOf=() => null, fromUuid=() => null, createCombat, logger=console}: {game: FightGame; createCombat?(data: object): Promise<FightCombat | null | undefined>; aware?: Notices; logger?: Pick<Console, "warn">;
  /** The rider controlling a mount, whose place in the order the mount follows (foundry-v14-mounts). */
  riderOf?(mount: FightToken): FightToken | null | undefined; fromUuid?(uuid: string): Promise<unknown> | unknown;
  ask: {surprised(rows: FightRow[]): Promise<string[] | null>;
    fight?(offer: {name: string; scene: string; fighters: FightRow[]; surprised: FightRow[]}): Promise<{fighters: string[]; surprised: string[]} | null>}}) {
  const isActiveGM = () => Boolean(game.user?.id) && (game.users?.activeGM?.id === game.user?.id);
  const setting = (key: string) => game.settings?.get("wildpath", key);
  const legacy = () => setting("rulesVersion") === "2014";
  /** The question under way for each Combat: everyone who rolls meanwhile waits for the same one. */
  const asking = new Map<string, Promise<void>>();
  /** The Scenes whose offer is open, and the world time at which the GM declined one. */
  const offering = new Set<string>();
  const declined = new Map<string, number>();
  const combats = () => [...(game.combats ?? [])];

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

  /** Whose turn `token`'s creature acts on: a controlled mount's rider, a summon without a turn of its own its summoner on the Scene, else itself. */
  function standsFor(token: FightToken): FightToken {
    const rider = riderOf(token);
    if ( rider || takesTurns(token) ) return rider ?? token;
    const summoner = (summonerFromToken as (token: unknown) => FightActor | null)(token);
    return (summoner && [...(token.parent?.tokens ?? [])].find(({actor}) => actor?.uuid === summoner.uuid)) || token;
  }

  /** Whether `token`'s creature is in `combat`, or acts there on the turn of one that is. */
  const takesPart = (token: FightToken, combat: FightCombat) => inFight(token, combat) || inFight(standsFor(token), combat)
    || [...combat.combatants].some(({actor}) => Boolean(actor) && (controllersOfToken(token) as string[]).includes(actor!.uuid));

  /**
   * Those of `tokens` that would join `combat`, each as whom it stands for, and once however many Tokens its creature has. Not one in a fight
   * already, begun or not (the GM's own planning), one that takes no turns, nor one whose controller fights: it acts on that one's turn, or
   * the GM left it out.
   */
  function entering(tokens: Iterable<FightToken>, combat: FightCombat | null) {
    const each = new Map([...tokens].map(standsFor).filter(({actor}) => actor).map(token => [token.actor!.uuid, token]));
    return [...each.values()].filter(token => isCreature(token.actor) && takesTurns(token)
      && !(combat && takesPart(token, combat)) && !combats().some(fight => combatantOf(token, fight)));
  }

  /** The user of a completed Action and those it was hostile to join the fight one of them is in. */
  async function draw(source: FightToken, struck: FightToken[]) {
    const involved = [source, ...struck];
    const combat = involved.map(token => combats().find(each => each.started && takesPart(token, each))).find(Boolean);
    if ( !combat || (setting("joinFights") !== true) ) return;
    const joining = entering(involved, combat);
    const radius = Number(setting("joinAlliesRadius")) || 0;
    const allies = (radius > 0) ? entering([...(source.parent?.tokens ?? [])].filter(token => joining.some(joined => sideOfToken(joined)
      && (sideOfToken(joined) === sideOfToken(token)) && ((tokenDistance(joined as never, token as never) ?? Infinity) <= radius))), combat) : [];
    const all = [...new Set([...joining, ...allies])];
    if ( all.length ) await combat.join(all);
  }

  const fightOn = (scene: FightScene) => combats().find(each => each.started && ((each.scene?.id === scene.id) || [...each.combatants].some(({sceneId}) => sceneId === scene.id)));

  /** Who a completed Action was hostile to, and its user. */
  async function hostility(state: FightState | null | undefined) {
    const source = (state && isActiveGM()) ? await fromUuid(String(state.source?.tokenRef ?? "")) as FightToken | null : null;
    return {source, struck: source?.parent ? hostileTargets(state!, source) : []};
  }

  /**
   * The fight an Action that has just completed would start, or null. Judged before anything ends with that Action (Invisible,
   * a creature's life), as it was unnoticed until then; its user is never Surprised by it. Not with a target of the user's own side or none, nor where the GM has either
   * in a fight not begun: they are setting it up.
   */
  async function prepare({state}: {state?: FightState | null}): Promise<FightOffer | null> {
    if ( setting("offerFights") !== true ) return null;
    const {source, struck} = await hostility(state);
    const scene = source?.parent;
    if ( !scene ) return null;
    const user = standsFor(source);
    if ( !isBody(user.actor) || !struck.map(standsFor).some(token => isBody(token.actor) && opposed(token, user)) ) return null;
    const involved = [source, ...struck];
    // Play went on to another fight since the GM declined one.
    if ( fightOn(scene) ) {
      declined.delete(scene.id);
      return null;
    }
    if ( offering.has(scene.id) || involved.some(token => combats().some(each => takesPart(token, each))) ) return null;
    const since = worldTimeOf(game as never) - (declined.get(scene.id) ?? -Infinity);
    if ( (since >= 0) && (since < QUIET) ) return null;
    const drawnIn = [...scene.tokens].filter(token => sideOfToken(token) && isCreature(token.actor)
      && involved.some(other => aware(token, other) || ((tokenDistance(token as never, other as never) ?? Infinity) <= NEAR)));
    const fighters = entering([...involved, ...drawnIn], null);
    const surprised = (setting("suggestSurprise") === true)
      ? suggestedSurprised(fighters.map(token => ({token, actor: token.actor ?? null, hidden: Boolean(token.hidden)})), aware).map(({token}) => token).filter(token => token !== user) : [];
    return {source, fighters, surprised};
  }

  /** Asks the GM about `offer`, and starts the fight they confirm. */
  async function offerFight({source, fighters, surprised}: FightOffer) {
    const scene = source.parent!;
    const living = fighters.filter(({id, actor}) => scene.tokens.get(id) && isCreature(actor));
    if ( !living.some(token => living.some(other => opposed(token, other))) || offering.has(scene.id) ) return;
    offering.add(scene.id);
    try {
      const answer = await ask.fight?.({name: source.name ?? "", scene: scene.name ?? "", fighters: living.map(rowOf), surprised: surprised.filter(token => living.includes(token)).map(rowOf)});
      const chosen = living.filter(({id, actor}) => answer?.fighters.includes(id) && scene.tokens.get(id) && isCreature(actor));
      if ( !chosen.length ) return void declined.set(scene.id, worldTimeOf(game as never));
      await begin(scene, chosen, chosen.filter(({id}) => answer!.surprised.includes(id)));
    } finally {
      offering.delete(scene.id);
    }
  }

  /** Starts a fight of `chosen` on `scene`: in the one the GM made meanwhile or an empty one, else a new one. */
  async function begin(scene: FightScene, chosen: FightToken[], surprised: FightToken[]) {
    const running = fightOn(scene);
    if ( running ) return void await running.join(chosen);
    const waiting = combats().filter(each => !each.started);
    const made = waiting.find(each => chosen.some(token => inFight(token, each)))
      ?? waiting.find(each => ![...each.combatants].length && (!each.scene || (each.scene.id === scene.id)));
    // Answered in the same window, so not asked again as Initiative is rolled.
    if ( made ) await made.setFlag("wildpath", "surpriseAsked", true);
    const combat = made ?? await createCombat?.({scene: scene.id, active: true, flags: {wildpath: {surpriseAsked: true}}});
    if ( !combat ) return;
    if ( !combat.active ) await combat.activate();
    await surprise(surprised.map(({actor}) => actor));
    await combat.join(chosen);
    if ( !combat.started ) await combat.startCombat();
  }

  /** A Scene became the active one: play has moved on, so a fight declined before is offered again. */
  function onSceneActivated() {
    declined.clear();
  }

  /**
   * An Action or a reaction completed, `offer` what `prepare` made of it. Its caller does not wait: a window or a physical
   * Initiative roll asks someone.
   */
  async function afterResolution({state}: {state?: FightState | null}, offer: FightOffer | null = null) {
    if ( offer && !fightOn(offer.source.parent!) ) return offerFight(offer);
    const {source, struck} = await hostility(state);
    if ( struck.length ) await draw(source!, struck);
  }

  return {beforeInitiative, handleSurprise, prepare, afterResolution, onSceneActivated};
}
