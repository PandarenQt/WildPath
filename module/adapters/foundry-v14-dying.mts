import {mutationTargetIdentity} from "../helpers/mutation-target.mjs";
import {resolveTargetLookupValue, sameTargetRefs, targetLookupRefs} from "../helpers/target-actor-refs.mjs";
import {creatureFacts} from "../helpers/creature-facts.mjs";
import {creaturesWithEffects, runAuthorityAction, tokenSource} from "./foundry-v14-automation-dispatcher.mjs";
import {zeroHpFor, beginPhase, killsAtZeroFor} from "./foundry-v14-zero-hp.mjs";
import {foundryActorSystemSnapshot} from "./foundry-v14-actor-system-adapter.mjs";
import {commitActorResourceMutationPlan} from "../resolvers/resource-resolver.mjs";
import {creatureToken, creatureTokens} from "./foundry-v14-creature-tokens.mjs";
import {summonTokenOf} from "../helpers/related-creatures.mjs";
import {summonEnded} from "./foundry-v14-summons.mjs";
import {effectsFrom, endsOn, itemCounts, ruleAttuned, summonedOwners} from "../helpers/effect-sources.mjs";
import {isObject} from "../helpers/crafting.mjs";
import {combatTurnKey} from "../helpers/combat.mjs";
import {damageFacts} from "../helpers/damage-facts.mjs";
import {tokensHostile, type SidedToken} from "./foundry-v14-hostility.mjs";
import {foundryTokenCreatureSize} from "./foundry-v14-tactical-grid-adapter.mjs";
import {rolledTargets} from "../helpers/forced-movement.mjs";
import {hiddenSpeaker} from "../helpers/entity-refs.mjs";
import {standsNoChance} from "../resolvers/durability-resolver.mjs";
import {KNOCKED_OUT, isDying, knockOutEffects, savesForDeath} from "../helpers/death-saves.mjs";

/**
 * Dying and death (maintainer decision, 2026-10-14: the 2024 rules, with Pathfinder 2e's conventions where they
 * leave room). Dead is 0 health, Defeated, and three failed death saves. A character dropped to 0 falls
 * Unconscious and makes a death save at the start of each of its turns; an NPC dies at 0, the common 2024 table
 * practice and PF2e's default. Damage at 0 is a failed save (two on a critical hit), damage of at least the
 * creature's maximum health kills outright, healing wakes it, and Exhaustion 6 kills.
 */

type Data = Record<string, unknown>;
export interface DeathSaves {successes: number; failures: number}
export interface DurabilityChange {type?: string; from?: number; to?: number; max?: number; amount?: number; overflow?: number;
  metadata?: {notHealing?: boolean} | null}
/** A creature an Action reduced to 0 Hit Points: its refs and what `creature.dropped` tells of it (`event.data`). */
export interface DroppedCreature {actorRef: string; actorId: string; tokenId: string | null;
  data: {killed: boolean; targetType?: string | null; targetSubtype?: string | null; hostile: boolean; size: string | null; challenge: number | null} & DamageFacts}
/** damageFacts: a hit's damage, each type of it, and what its dice show when that is known. */
interface DamageFacts {damage: number; damageByType: Record<string, number>; dice?: Data}
export interface DyingConsequence {die?: boolean; unconscious?: boolean; wake?: boolean; heal?: number; deathSaves?: DeathSaves;
  atZero?: boolean; knockedOut?: boolean}

export const DEATH_SAVE_DC = 10;
const RESET: DeathSaves = Object.freeze({successes: 0, failures: 0});
const STABLE: DeathSaves = Object.freeze({successes: 3, failures: 0});
const DAMAGE = new Set(["damage", "durabilityDamage"]);
/** A plan's damage after its creature's defenses, more than its Hit Points included. */
const damageResultOf = (entry: Data) => (entry.plan as {metadata?: {damageResult?: {byDamageType?: Record<string, number>}}} | undefined)?.metadata?.damageResult;
interface Listener {disabled?: boolean; system?: {active?: boolean; ruleElements?: Data[]}}
const carriesTrigger = ({disabled, system}: Listener, event="damage.taken") => !disabled && (system?.active !== false)
  && (system?.ruleElements ?? []).some(rule => (rule.type === "Trigger") && ((rule.data as Data | undefined)?.event === event));
const factsOf = damageFacts as unknown as (results: unknown[]) => DamageFacts;
// The untyped lookup helpers; these are the only places their shapes are asserted.
const lookupActor = resolveTargetLookupValue as unknown as (lookup: unknown, target: Data, payload: unknown,
  options: {selectValue(value: unknown): unknown}) => unknown;
const refsOf = targetLookupRefs as unknown as (target: Data) => string[];
const HEALING = new Set(["healing", "durabilityHealing"]);

/** What a change to a creature's health means under the dying rules, or null when nothing follows. */
export function dyingAfterChange({change, critical=false, character=true, deathSaves=RESET}: {
  change: DurabilityChange; critical?: boolean; character?: boolean; deathSaves?: DeathSaves;
}): DyingConsequence | null {
  const from = Number(change.from) || 0;
  const to = Number(change.to) || 0;
  const max = Number(change.max) || 0;
  const amount = Number(change.amount) || 0;
  if ( DAMAGE.has(String(change.type)) && (amount > 0) ) {
    if ( (from > 0) && (to === 0) ) {
      // Massive damage: what is left after reaching 0 is at least the maximum.
      if ( !character || ((Number(change.overflow) || 0) >= max) ) return {die: true};
      return {unconscious: true, deathSaves: {...RESET}};
    }
    if ( from === 0 ) {
      if ( !character || (amount >= max) ) return {die: true};
      // 2024: a stable creature that takes damage stops being stable, and its death saves start over.
      const counted = deathSaves.successes >= 3 ? RESET : deathSaves;
      const failures = counted.failures + (critical ? 2 : 1);
      return failures >= 3 ? {die: true} : {deathSaves: {...counted, failures}};
    }
  }
  if ( HEALING.has(String(change.type)) && (from === 0) && (to > 0) ) return {wake: true, deathSaves: {...RESET}};
  return null;
}

/** When a creature became stable and how long it waits to regain 1 health: `hours` (1d4), counting rests' hours. */
export interface StableSince {worldTime: number; hours: number; restHours?: number; atZero?: boolean}

/** 2024: a stable creature regains 1 health after 1d4 hours. World time counts, and so do the hours of its rests. */
export function stableRecovered(since: StableSince | null | undefined, worldTime: number) {
  if ( !since ) return false;
  const waited = ((Number(worldTime) || 0) - (Number(since.worldTime) || 0)) + ((Number(since.restHours) || 0) * 3600);
  return waited >= (Math.max(1, Number(since.hours) || 1) * 3600);
}

/** A death save: 10 or higher (`dc`: what the world's setting asks) succeeds; a natural 1 is two failures; a natural 20 brings the creature back with 1. */
export function deathSaveResult({natural, total, deathSaves=RESET, dc=DEATH_SAVE_DC}: {natural: number; total: number; deathSaves?: DeathSaves; dc?: number}):
  DyingConsequence {
  if ( natural === 20 ) return {heal: 1, wake: true, deathSaves: {...RESET}};
  // The third success makes the creature stable (successes 3), and its failures reset (2024).
  if ( (natural !== 1) && (total >= dc) ) return {deathSaves: deathSaves.successes >= 2 ? {...STABLE}
    : {...deathSaves, successes: deathSaves.successes + 1}};
  const failures = deathSaves.failures + (natural === 1 ? 2 : 1);
  return failures >= 3 ? {die: true} : {deathSaves: {...deathSaves, failures}};
}

/** The lowest d20 that counts as a 20 on `actor`'s death saves (`RollOutcome` critical-range on `save.death`). */
function deathSaveCritical(actor: unknown) {
  const outcomes = (actor as {getRollOutcomes?(domains: string[]): Array<{outcome?: string; threshold?: number}>}).getRollOutcomes?.(["save.death"]) ?? [];
  return Math.min(20, ...outcomes.filter(entry => entry.outcome === "critical-range").map(entry => Number(entry.threshold)).filter(Number.isFinite));
}

/** One number of an Action's `deathSaves`: added to what the creature has, or set. */
interface DeathSaveChange {add?: number; set?: number}

/** What an Action's `deathSaves` makes of a dying creature's: a third failure is death, a third success stability. */
export function changedDeathSaves(spec: {failures?: DeathSaveChange; successes?: DeathSaveChange}, deathSaves: DeathSaves): DyingConsequence {
  // A failure given a stable creature starts its saves over, as damage does.
  const from = ((deathSaves.successes >= 3) && ((spec.failures?.add ?? 0) > 0)) ? RESET : deathSaves;
  const [failures, successes] = (["failures", "successes"] as const).map(key =>
    Math.min(Math.max(spec[key]?.set ?? (from[key] + (spec[key]?.add ?? 0)), 0), 3)) as [number, number];
  if ( failures >= 3 ) return {die: true};
  return {deathSaves: (successes >= 3) ? {...STABLE} : {successes, failures}};
}

interface RegenerationRule {type?: string; enabled?: boolean; data?: {event?: string; stoppedBy?: string[]; deferDeath?: boolean}}
/** A stopping rule read as its creature's turn ends, whose stopping damage counts until then. */
const atTurnEnd = (rule: RegenerationRule) => rule.data?.event === "turn.ended";
interface RepeatingEffect {disabled?: boolean; flags?: {wildpath?: {conditionEffect?: {metadata?: {repeatSave?: {onDamage?: boolean}}}}}}

interface DyingToken {id: string; parent?: {id: string} | null; flags?: {wildpath?: {leavesAtDeath?: boolean}}}
/** Whether a rule that lowers one of its ability scores (`AbilityScore` with `fatal`) finds it at 0. */
const drainedOut = (actor: DyingActor) => (actor.getAbilityScoreChanges?.() ?? [])
  .some(change => change.fatal && (Number(actor.system.abilities?.[change.ability]?.value ?? 1) <= 0));
const hitPoints = (actor: DyingActor) => Number(actor.system.resources?.health?.value) || 0;
interface SourceEffect {id: string}
const ofDeadSource = effectsFrom as unknown as (holder: unknown, source: unknown, game: unknown) => SourceEffect[];
const endsWithSource = (effect: SourceEffect) => endsOn(effect, "sourceDies") !== null;
interface DyingActor {
  deleteEmbeddedDocuments?(type: string, ids: string[], options?: object): Promise<unknown>;
  uuid: string; id: string; type?: string; name?: string; hasPlayerOwner?: boolean; isToken?: boolean; token?: DyingToken | null;
  getDependentTokens?(options: {linked?: boolean; concreteOnly?: boolean}): DyingToken[];
  flags?: {wildpath?: {stableSince?: StableSince; damageTaken?: Record<string, boolean>}};
  items?: Iterable<{system?: {active?: boolean; ruleElements?: RegenerationRule[]}}>;
  setFlag(scope: string, key: string, value: unknown): Promise<unknown>;
  unsetFlag(scope: string, key: string): Promise<unknown>;
  getAbilityScoreChanges?(): Array<{ability: string; fatal?: boolean}>;
  system: {abilities?: Record<string, {value?: number}>; resources?: {health?: {value?: number}}; deathSaves?: DeathSaves; dyingMode?: string;
    companion?: {controllers?: string[]}; details?: {type?: string}};
  effects: Iterable<{system?: {type?: string; level?: number}; parent?: unknown}>;
  /** WildPathActor's: a `hitPoints: "form"` transformation makes its Hit Points its form's (dropForm). */
  transformation?: {policy?: {formRef?: string; hitPoints?: {fresh?: boolean}}} | null;
  /** WildPathActor's: how far its Token stands from its form's body's (`form.distance`), null without one. */
  formDistance?: number | null;
  revertTransformation?(): Promise<unknown>;
  update(data: Data): Promise<unknown>;
  toggleCondition(type: string, options?: {levels?: number}): Promise<unknown>;
  toggleStatusEffect(id: string, options?: Data): Promise<unknown>;
}
interface Combatant {actor?: DyingActor | null; token?: DyingToken | null; tokenId?: string | null; sceneId?: string | null; defeated?: boolean;
  update(data: Data): Promise<unknown>}

/**
 * A creature's Regeneration: `turn.started` Triggers on its active features that name the damage that stops them
 * (`stoppedBy`) or put off its death at 0 health until its turn starts (`deferDeath`); a `turn.ended` one naming
 * `stoppedBy` too (a Hydra's regrowing heads). Not a suppressed one (itemCounts).
 */
const regenerationsOf = (actor: DyingActor) => [...(actor.items ?? [])].filter(item => itemCounts(item, actor))
  .flatMap(item => (item.system?.ruleElements ?? []).filter(rule => ruleAttuned(rule, item)))
  .filter(rule => (rule.type === "Trigger") && (rule.enabled !== false) && (rule.data?.stoppedBy?.length || rule.data?.deferDeath));

const hasCondition = (actor: DyingActor, id: string) => [...actor.effects].some(effect => effect.system?.type === id);
/** Exhaustion's sixth level is death. */
const diesOfExhaustion = (effect: {system?: {type?: string; level?: number}}) => (effect.system?.type === "exhaustion")
  && ((Number(effect.system.level) || 0) >= 6);
const exhaustedToDeath = (actor: DyingActor) => [...actor.effects].some(diesOfExhaustion);
const deathSavesOf = (actor: DyingActor): DeathSaves => ({successes: Number(actor.system.deathSaves?.successes) || 0,
  failures: Number(actor.system.deathSaves?.failures) || 0});

/**
 * What a health change means for `actor` under its own dying rule. Damage that `kills` at 0 (killsAtZeroFor) is any creature's
 * death there, as if it made no death saves, and no Regeneration puts it off. Damage that leaves it `stable` at 0
 * (stableAtZero) drops any creature Unconscious and stable instead, as one it `knockOut`s in 2014, which keeps 1 in 2024; massive damage still kills.
 * The preview of an Action reads it too (foundryActionOutcomes).
 */
export function dyingConsequence(actor: DyingActor, change: DurabilityChange, {critical=false, kills=false, stable=false, knockOut=false, legacyRules=false}:
  {critical?: boolean; kills?: boolean; stable?: boolean; knockOut?: boolean; legacyRules?: boolean} = {}) {
  if ( (stable || knockOut) && !kills ) {
    const own = dyingAfterChange({change, critical});
    if ( own?.unconscious ) return (knockOut && !legacyRules) ? {knockedOut: true} : {unconscious: true, deathSaves: {...STABLE}, atZero: true};
    // More of the attack that knocked it out (a smite went first): it already lies there, stable or kept at 1.
    const out = (actor.flags?.wildpath?.stableSince?.atZero === true) || (hitPoints(actor) > 0);
    if ( knockOut && out && own?.deathSaves ) return null;
  }
  const consequence = dyingAfterChange({change, critical, character: !kills && savesForDeath(actor), deathSaves: deathSavesOf(actor)});
  // A creature whose Regeneration puts off its death lies at 0 until its turn starts.
  if ( consequence?.die && !kills && !savesForDeath(actor) && regenerationsOf(actor).some(rule => rule.data?.deferDeath) ) {
    return {unconscious: true};
  }
  return consequence;
}

/** 1d4 hours, rolled with Foundry's dice. */
async function rollStableHours() {
  const Roll = (globalThis as {Roll?: new (formula: string) => {evaluate(): Promise<{total: number}>}}).Roll;
  return Roll ? (await new Roll("1d4").evaluate()).total : 1 + Math.floor(Math.random() * 4);
}

export function createFoundryDying({game, coordinator, resolveAction, logger=globalThis.console, rollHours=rollStableHours,
  fromUuid=uuid => (globalThis as {fromUuid?(uuid: string): Promise<unknown>}).fromUuid?.(uuid), removeTokens=async () => {},
  endWithSource=async () => {}}: {
  game: {user: {id: string}; users?: {activeGM?: {id: string} | null}; combats?: Iterable<{started?: boolean; combatants: Iterable<Combatant>}>;
    settings?: {get(scope: string, key: string): unknown}; i18n?: {localize(key: string): string; format?(key: string, data: Record<string, string>): string}; time?: {worldTime?: number}; actors?: Iterable<DyingActor>;
    scenes?: Iterable<{tokens?: Iterable<{actor?: DyingActor | null}>}>};
  coordinator: {resolveAuthorityAction(options: Data): Promise<{ok: boolean; state?: {status?: string}}>};
  resolveAction(options: Data): Promise<Data & {ok: boolean; reason?: string}>;
  logger?: {warn(...args: unknown[]): void};
  rollHours?: () => Promise<number>;
  fromUuid?: (uuid: string) => Promise<unknown> | unknown;
  /** The summons adapter's `dismiss`: Tokens leave the Scene with their Combatants (a summon's caster's marker too). */
  removeTokens?: (scene: NonNullable<DyingToken["parent"]>, tokenIds: string[]) => Promise<unknown>;
  /** Ends the dead creature's lasting areas that end with it (the runtime wires the areas adapter's `endWithSource`). */
  endWithSource?: (actor: DyingActor) => Promise<unknown>;
}) {
  let sequence = 0;
  /**
   * The creatures an Action this client committed gave Exhaustion 6 (its effect write's `wildpath.byAction`), killed with
   * that Action's killed by its afterResolution rather than by the effect hook mid-Action. One no afterResolution took (a
   * rolled-back Action's) is settled by the next settleDeaths if it still has Exhaustion 6.
   * shortcut: that next settleDeaths may be another creature's Action or a reaction finishing first, which settles it
   * before its own Action's other steps; key the set by resolution if Actions overlapping that way shows in play.
   */
  const exhaustedByAction = new Set<string>();
  /**
   * Those a reaction killed whose leaving Tokens wait for the Action it answers (settleDeaths' `answered`).
   * shortcut: a move has no settleDeaths of its own, so a mover's Token leaves with the next one; settle as a move ends if that shows in play.
   */
  const leaving = new Set<string>();
  // The damage each listening creature took this combat turn, by Actor UUID (dispatchDamageTaken).
  // shortcut: kept in memory, so a GM reload mid-turn starts the turn's total over; persist it if that shows in play.
  const turnDamage = new Map<string, {turn: string; amount: number}>();
  const isActiveGM = () => game.users?.activeGM?.id === game.user.id;
  // Three failures count at 0 Hit Points only: one brought back (its Dead gone, healed) is alive before onDeadEnded resets them.
  const isDead = (actor: DyingActor) => hasCondition(actor, "dead")
    || ((deathSavesOf(actor).failures >= 3) && (hitPoints(actor) === 0));
  const worldTime = () => Number(game.time?.worldTime) || 0;
  const legacyRules = () => game.settings?.get("wildpath", "rulesVersion") === "2014";
  /** What a death save must reach, a world setting (deathSaveDC). */
  const deathSaveDC = () => {
    const dc = game.settings?.get("wildpath", "deathSaveDC");
    return (Number.isInteger(dc) && (Number(dc) > 0)) ? Number(dc) : DEATH_SAVE_DC;
  };
  /** A world setting (exhaustionAtZero): dropping to 0 Hit Points gives a level of Exhaustion. */
  const exhaust = async (actor: DyingActor) => {
    if ( (game.settings?.get("wildpath", "exhaustionAtZero") === true)
      && !(actor as {getConditionImmunities?(): readonly string[]}).getConditionImmunities?.().includes("exhaustion") ) await actor.toggleCondition("exhaustion");
  };

  /** A creature just became stable: it starts waiting 1d4 hours to regain 1 health. */
  async function markStable(actor: DyingActor, atZero=false) {
    if ( actor.flags?.wildpath?.stableSince ) return;
    // `atZero`: an Action's stableAtZero left it so, which spares one that makes no death saves at its turn start.
    await actor.setFlag("wildpath", "stableSince", {worldTime: worldTime(), hours: await rollHours(), ...(atZero ? {atZero: true} : {})});
  }

  async function clearStable(actor: DyingActor) {
    if ( actor.flags?.wildpath?.stableSince ) await actor.unsetFlag("wildpath", "stableSince");
  }

  const tellSummoner = (actor: DyingActor) => summonEnded((summonTokenOf as (actor: unknown, game: unknown) => never)(actor, game), "dropped", {game: (globalThis as {game?: unknown}).game ?? game, logger});

  /** It dropped to 0 Hit Points: its summoner's `summon.ended` Triggers, and its own and its neighbours' on `creature.downed`. */
  async function downed(actor: DyingActor) {
    tellSummoner(actor);
    await raise("creature.downed", actor, undefined, "Wild Path | A drop trigger failed");
  }

  async function markDefeated(actor: DyingActor, defeated: boolean) {
    for ( const combat of game.combats ?? [] ) {
      for ( const combatant of combat.combatants ) {
        if ( (combatant.actor?.uuid === actor.uuid) && (Boolean(combatant.defeated) !== defeated) ) await combatant.update({defeated});
      }
    }
  }

  /** Dead: 0 health, three failed death saves, and Defeated (the Token's dead overlay and every Combatant). */
  async function die(actor: DyingActor) {
    // A death no damage brought (one that did was told by afterPlans).
    const standing = hitPoints(actor) > 0;
    await actor.update({"system.resources.health.value": 0, "system.deathSaves": {successes: 0, failures: 3}});
    await clearStable(actor);
    const defeated = (globalThis as {CONFIG?: {specialStatusEffects?: {DEFEATED?: string}}}).CONFIG?.specialStatusEffects?.DEFEATED ?? "dead";
    if ( !hasCondition(actor, defeated) ) await actor.toggleStatusEffect(defeated, {active: true, overlay: true});
    await markDefeated(actor, true);
    if ( standing ) await downed(actor);
    // What it does as it dies (a mephit's Death Burst): its automatic triggers on `creature.died`.
    await raise("creature.died", actor, undefined, "Wild Path | A death trigger failed");
  }

  /** `actor`'s automatic triggers on `type`; a failing trigger is logged, not thrown, so the dying rules still finish. */
  async function raise(type: string, actor: DyingActor, data: Data | undefined, failure: string, tags: readonly string[] = []) {
    try {
      await (globalThis as {game?: {wildpath?: {automation?: {dispatch?(type: string, data: Data): Promise<unknown>}}}}).game?.wildpath
        ?.automation?.dispatch?.(type, {actor, token: creatureToken(actor, game), ...(data ? {data} : {}), ...(tags.length ? {tags} : {})});
    } catch (error) {
      logger.warn(failure, error);
    }
  }

  /**
   * What ends with a creature's death, settled once nothing still runs on it: its lasting areas that end with it
   * (`endWithSource`), first so nobody is saved against again; the effects it gave that end with it (endsOn
   * `"sourceDies"`: a row's `metadata.endsWhen`), on any creature; then its Tokens flagged
   * `flags.wildpath.leavesAtDeath: true`, removed with their Combatants (`removeTokens`). A broken object that still holds
   * gear (a chest) keeps its Token, to be searched as a dead creature is: an unlinked Token's Items go with it.
   */
  async function settle(actor: DyingActor, answered: Data | null = null) {
    try {
      await endWithSource(actor);
      // Before its Tokens go, as effectsFrom knows the giver by them.
      // shortcut: effectsFrom skips disabled effects, so one suppressed as its giver dies stays; include them if a
      // suppressed sourceDies effect turns up.
      for ( const holder of creaturesWithEffects(game) ) {
        if ( ![...holder.effects].some(effect => endsWithSource(effect as SourceEffect)) ) continue;
        const ended = ofDeadSource(holder, actor, game).filter(endsWithSource).map(effect => effect.id);
        if ( ended.length ) await holder.deleteEmbeddedDocuments?.("ActiveEffect", ended, {wildpath: {endedBy: "sourceDies"}});
      }
      const holdsGear = (actor.system.details?.type === "object") && [...(actor.items ?? [])].some(isObject as (item: unknown) => boolean);
      const leavers = holdsGear ? [] : creatureTokens(actor).filter(token => token.flags?.wildpath?.leavesAtDeath === true);
      if ( leavers.length && answered ) {
        const {source, targets} = answered as {source?: Data | null; targets?: Array<Data | null>};
        const refs = [source, ...(targets ?? [])].map(ref => ref?.tokenId ?? null);
        if ( creatureTokens(actor).some(token => refs.includes(token.id)) ) {
          leaving.add(actor.uuid);
          return;
        }
      }
      for ( const token of leavers ) {
        if ( token.parent ) await removeTokens(token.parent, [token.id]);
      }
    } catch (error) {
      logger.warn("Wild Path | Settling a death failed", error);
    }
  }

  /**
   * A death its condition damage brought in a turn start ends its creature's lasting areas at once (Combat, right after
   * `afterPlans`), so none of them answers that turn start; the rest of its settling waits for `onTurnStart`, whose
   * settle finds those areas gone.
   */
  async function endAreas(actor: DyingActor) {
    if ( !isActiveGM() ) return;
    try {
      await endWithSource(actor);
    } catch (error) {
      logger.warn("Wild Path | Settling a death failed", error);
    }
  }

  /**
   * The creatures an Action killed (its `killed`), settled last in the runtime's afterCompleted, before the follow-ups
   * it starts and does not await (the active GM); first, an Action's Exhaustion 6 no afterResolution took dies with them.
   * With `answered`, the event a reaction answers: the Tokens of a creature in it stay until the next Action's, as the
   * one going on still writes to it (it pays, its hit lands).
   */
  async function settleDeaths(actorUuids: readonly string[], answered: Data | null = null) {
    if ( !isActiveGM() ) return;
    const left = [...exhaustedByAction];
    exhaustedByAction.clear();
    const exhausted: string[] = [];
    for ( const uuid of left ) {
      const actor = await fromUuid(uuid) as DyingActor | null;
      if ( actor && exhaustedToDeath(actor) && await apply(actor, {die: true}) ) exhausted.push(uuid);
    }
    const waited = answered ? [] : [...leaving];
    if ( !answered ) leaving.clear();
    for ( const uuid of new Set([...actorUuids, ...exhausted, ...waited]) ) {
      const actor = await fromUuid(uuid) as DyingActor | null;
      // One brought back meanwhile stays.
      if ( actor && (!waited.includes(uuid) || isDead(actor)) ) await settle(actor, answered);
    }
  }

  /** True when it killed `actor`: one already dead (a corpse, even one healed since) is never killed again. */
  async function apply(actor: DyingActor, given: DyingConsequence | null, notHealing=false): Promise<boolean> {
    if ( !given || isDead(actor) ) return false;
    // A creature that can't regain Hit Points (Chill Touch) neither heals nor wakes, and its death saves don't start over;
    // Hit Points gained with their maximum (Aid) are no healing.
    const blocked = !notHealing && ((actor as unknown as {system?: {resourceCaps?: {healing?: number}}}).system?.resourceCaps?.healing === 0)
      && Boolean(given.heal || given.wake);
    const {deathSaves: _reset, ...kept} = given;
    const consequence: DyingConsequence = blocked ? {...kept, heal: 0, wake: false} : given;
    if ( consequence.die ) {
      await die(actor);
      return true;
    }
    if ( consequence.knockedOut ) {
      await knockedOut(actor);
      return false;
    }
    const update: Data = {};
    if ( consequence.deathSaves ) update["system.deathSaves"] = consequence.deathSaves;
    if ( consequence.heal ) update["system.resources.health.value"] = consequence.heal;
    if ( Object.keys(update).length ) await actor.update(update);
    // Stability starts the wait for 1 health; healing, waking or a death save starting over ends it.
    if ( (consequence.deathSaves?.successes ?? 0) >= 3 ) await markStable(actor, consequence.atZero === true);
    else if ( consequence.deathSaves || consequence.heal || consequence.wake ) await clearStable(actor);
    if ( consequence.unconscious && !hasCondition(actor, "unconscious") ) await actor.toggleCondition("unconscious");
    if ( consequence.unconscious ) await exhaust(actor);
    if ( consequence.wake && hasCondition(actor, "unconscious") ) await actor.toggleCondition("unconscious", {levels: -1});
    return false;
  }

  /**
   * 2024: a creature a melee attack knocks out keeps 1 Hit Point and is Unconscious until it regains any, a Short Rest
   * (1 hour) is over, or another creature gives it first aid (Free: a DC 10 Medicine check).
   */
  async function knockedOut(actor: DyingActor) {
    // Kept at 1 is no healing (rescueAtZero).
    await (actor.update as (data: Data, options?: Data) => Promise<unknown>).call(actor, {"system.resources.health.value": 1},
      {wildpath: {notHealing: true}});
    // Already out, by a smite on the same hit.
    if ( knockOutEffects(actor).length ) return;
    const token = creatureToken(actor, game);
    const where = tokenSource(token);
    const label = game.i18n?.localize("WILDPATH.DYING.KnockedOut") ?? "Knocked out";
    await runAuthorityAction({coordinator, resolveAction, logger, senderUserId: game.user.id,
      resolutionId: `knock-out:${actor.uuid}:${++sequence}`, label, actorRef: actor.uuid, source: where, target: {actorRef: actor.uuid, ...where},
      definition: {schemaVersion: 1, id: KNOCKED_OUT, label, costs: {allOf: []}, effects: [{id: "knocked-out", type: "condition",
        conditionId: "unconscious", duration: {value: 1, units: "hours"},
        metadata: {endsWhen: "healed", escapeDC: 10, escapeSkills: ["medicine"], escapeByOthers: "only"}}]}});
  }

  /**
   * The damage types that stop a creature's Regeneration, recorded when it takes them (more than 0); they count until
   * its next turn starts.
   */
  async function recordStoppingDamage(actor: DyingActor, entry: Data) {
    const stopping = new Set(regenerationsOf(actor).flatMap(rule => rule.data?.stoppedBy ?? []));
    const taken = ((entry.plan as {metadata?: {damageResult?: {byDamageType?: Record<string, number>}}} | undefined)
      ?.metadata?.damageResult?.byDamageType) ?? {};
    const types = Object.entries(taken).filter(([type, amount]) => stopping.has(type) && (Number(amount) > 0)
      && !actor.flags?.wildpath?.damageTaken?.[type]).map(([type]) => type);
    if ( types.length ) await actor.update(Object.fromEntries(types.map(type => [`flags.wildpath.damageTaken.${type}`, true])));
  }

  /**
   * What a creature took, by type, for its own `damage.taken` automation triggers (a Flesh Golem's Aversion to Fire):
   * `event.data.damageTaken.<type>` is true for each type it took more than 0 of. Only a creature that has such a trigger
   * (on an Item or an effect), or an effect whose save its damage repeats, is dispatched for, so every other hit costs nothing.
   * `event.data.damage` is what this hit dealt it, every type together, beside `damageByType` and `dice` (damageFacts).
   * `event.data.damageThisTurn` is all it took this combat turn, this hit included, and `damageBeforeThisTurn` what it took
   * before this hit, so a Trigger can answer the hit that brings a turn's damage to a threshold (Jagged Sliver of Tarrasque
   * Tooth: "If you take 20 or more damage in one turn": `atLeast` the one and not the other). Outside combat each hit is
   * its own turn. `event.data.resolutionId` is the Action that dealt it, none outside one: an effect it gave does not
   * repeat its save at once (repeatSaveGroups). Its tags are that Action's own (`definition.tags`), which a Trigger's `match`
   * reads: damage passed on (`shared-damage`) is not passed on again.
   */
  async function dispatchDamageTaken(actor: DyingActor, entry: Data, resolutionId: string | null = null, tags: readonly string[] = [], damagerRef: string | null = null) {
    await dispatchTaken(actor, entry, resolutionId, tags, damagerRef);
    // `damage.subjected`: what it was dealt before its defenses, so one Immune to it answers too (an ooze that splits), and
    // whether this brought it to half its Hit Points (`becameBloodied`).
    if ( ![...summonedOwners(actor), ...((actor as unknown as {items?: Iterable<Listener>}).items ?? []),
      ...((actor as unknown as {effects?: Iterable<Listener>}).effects ?? [])].some(owner => carriesTrigger(owner as Listener, "damage.subjected")) ) return;
    const change = ((entry.plan as DurabilityChange | undefined) ?? entry) as DurabilityChange & {max?: number};
    const dealt = (entry.plan as {metadata?: {originalDamageResult?: unknown}} | undefined)?.metadata?.originalDamageResult ?? damageResultOf(entry);
    const facts = factsOf([dealt]);
    const half = (Number(change.max) || 0) / 2;
    const becameBloodied = ((Number(change.from) || 0) > half) && ((Number(change.to) || 0) <= half);
    if ( !facts.damage && !becameBloodied ) return;
    await raise("damage.subjected", actor, {...facts, becameBloodied, ...(resolutionId ? {resolutionId} : {})}, "Wild Path | A damage trigger failed");
  }

  /** `damage.taken` alone, after its defenses. */
  async function dispatchTaken(actor: DyingActor, entry: Data, resolutionId: string | null = null, tags: readonly string[] = [], damagerRef: string | null = null) {
    const listens = (summonedOwners(actor) as Array<{system: {ruleElements?: Data[]}}>).some(owner => carriesTrigger(owner)) || [...((actor as unknown as {items?: Iterable<{system?: {active?: boolean; ruleElements?: Data[]}}>}).items ?? [])]
      .some(item => (item.system?.active !== false) && carriesTrigger(item))
      // An effect whose save its creature repeats as it takes damage (Dominate Person), or whose own Trigger answers it
      // (Oil's burning): the automation dispatcher runs both.
      || [...((actor as unknown as {effects?: Iterable<RepeatingEffect & {system?: {ruleElements?: Data[]}}>}).effects ?? [])]
        .some(effect => !effect.disabled && ((effect.flags?.wildpath?.conditionEffect?.metadata?.repeatSave?.onDamage === true)
          || carriesTrigger(effect)));
    if ( !listens ) return;
    const facts = factsOf([damageResultOf(entry)]);
    const types = Object.keys(facts.damageByType);
    if ( !types.length ) return;
    const amount = facts.damage;
    const turn = combatTurnKey(actor, game);
    const recorded = turnDamage.get(actor.uuid);
    const before = (turn && (recorded?.turn === turn)) ? recorded.amount : 0;
    if ( turn ) turnDamage.set(actor.uuid, {turn, amount: before + amount});
    await raise("damage.taken", actor, {damageTaken: Object.fromEntries(types.map(type => [type, true])),
      ...facts, damageThisTurn: before + amount, damageBeforeThisTurn: before, ...(resolutionId ? {resolutionId} : {}), ...(damagerRef ? {damagerRef} : {})}, "Wild Path | A damage trigger failed", tags);
  }

  /**
   * The health changes `plans` committed on `actor` (a condition's damage at turn start). With `rescue`, damage outside
   * an Action that dropped it to 0 may keep it up first (rescueAtZero); an Action's own damage was checked before
   * commit, so `afterResolution` rescues only a drop its commit's rebase newly made (`zeroHpUnchecked`). True when they killed it.
   * A creature in a `hitPoints: "form"` form that drops to 0 drops its form instead (dropForm): `killed` collects a form
   * that died (an Action's), and `dropped` (shared across one Action's plans) skips its later plans. `apart`: its Triggers
   * on the damage (an ooze splitting) are not awaited, as they run Actions and a reaction's parent waits for it.
   * `spentWards`: the effects that kept a creature up earlier in the Action (zeroHpFor).
   */
  async function afterPlans(actor: DyingActor | null, plans: readonly Data[] = [], {critical=false, rescue=false, killed=null,
    dropped=new Set<string>(), kills=false, stable=false, knockOut=false, definition=null, resolutionId=null, damagerRef=null, apart=false, spentWards=[]}: {critical?: boolean; rescue?: boolean; killed?: string[] | null;
    dropped?: Set<string>; kills?: boolean; stable?: boolean; knockOut?: boolean; definition?: Data | null; resolutionId?: string | null; damagerRef?: string | null;
    apart?: boolean; spentWards?: readonly unknown[]}={}) {
    if ( !actor || !isActiveGM() ) return false;
    let died = false;
    let fell = false;
    for ( const entry of plans ) {
      // shortcut: its later plans were its form's Hit Points, which dropForm left the form at 0, so they are dropped (a
      // second ray's failed death save on a body that makes them); carry them to the form if a table needs it.
      if ( dropped.has(actor.uuid) ) break;
      const change = ((entry.plan as DurabilityChange | undefined) ?? entry) as DurabilityChange & {type?: string};
      const type = String((entry.plan ? (change.type ?? entry.type) : entry.type) ?? "");
      const rescued = rescue && DAMAGE.has(type) && await rescueAtZero(actor, change as DurabilityChange & Data, critical, definition, spentWards);
      // Kept up at 1, it still took the damage (a dominated Zombie's repeated save).
      if ( DAMAGE.has(type) ) await recordStoppingDamage(actor, entry);
      if ( DAMAGE.has(type) ) {
        const told = dispatchDamageTaken(actor, entry, resolutionId, (definition?.tags as string[] | undefined) ?? [], damagerRef);
        if ( apart ) told.catch(error => logger.warn("Wild Path | A damage trigger failed", error));
        else await told;
      }
      if ( rescued ) continue;
      fell ||= DAMAGE.has(type) && ((Number(change.from) || 0) > 0) && ((Number(change.to) || 0) === 0);
      if ( DAMAGE.has(type) && actor.transformation?.policy?.hitPoints && ((Number(change.amount) || 0) > 0)
        && ((Number(change.to) || 0) === 0) ) {
        dropped.add(actor.uuid);
        await dropForm(actor, entry, {...change, type}, critical, killed);
        continue;
      }
      died = await apply(actor, consequenceOf(actor, {...change, type}, critical, kills, stable, knockOut),
        change.metadata?.notHealing === true) || died;
    }
    if ( fell && !dropped.has(actor.uuid) && (hitPoints(actor) === 0) ) {
      const told = downed(actor);
      if ( !apart ) await told;
    }
    return died;
  }

  /**
   * "It drops to 0 Hit Points" with no damage (2014: out of breath): nothing reduces it, but its own drop-to-0 rule may
   * keep it up, and what follows is its own dying rule. True when it died of it.
   */
  async function dropToZero(actor: DyingActor) {
    const health = actor.system.resources?.health as {value?: number; max?: number} | undefined;
    const from = Number(health?.value) || 0;
    if ( !isActiveGM() || (from <= 0) || isDead(actor) ) return false;
    await actor.update({"system.resources.health.value": 0});
    const died = await afterPlans(actor, [{type: "damage", from, to: 0, max: Number(health?.max) || from, amount: from, overflow: 0}], {rescue: true});
    if ( died ) await settle(actor);
    return died;
  }

  const consequenceOf = (actor: DyingActor, change: DurabilityChange, critical: boolean, kills=false, stable=false, knockOut=false) =>
    dyingConsequence(actor, change, {critical, kills, stable, knockOut, legacyRules: legacyRules()});

  /**
   * A creature whose Hit Points are its form's (`transform.hitPoints: "form"`: a possession) dropped to 0: not its own
   * dying rule but its form's. It reverts first, so it has its own Hit Points back and the form is given the 0 left (the
   * damage past 0 stays with the form); the form records the damage that stops its own Regeneration, then takes the
   * drop under its own rule (an NPC dies, one that makes death saves falls Unconscious, massive damage against the
   * maximum it lent kills either); last, the creature's `form.dropped` Triggers run with `{formRef, died, distance}`, `died`
   * true when the form is dead (also when its own Token was killed earlier in the Action), `distance` its `form.distance`
   * measured before the revert trades the Tokens back (absent without one). A form this drop killed counts
   * among an Action's `killed`, settled with them; outside an Action (a condition's damage at the creature's turn start)
   * it settles at once, as it is not the creature whose turn it is.
   */
  async function dropForm(actor: DyingActor, entry: Data, change: DurabilityChange, critical: boolean, killed: string[] | null) {
    const {formRef: ref, hitPoints} = actor.transformation?.policy ?? {};
    const formRef = String(ref ?? "");
    const distance = actor.formDistance ?? null;
    await actor.revertTransformation?.();
    // `fresh`: the form is a stat block, which takes nothing. shortcut: damage past 0 is lost; carry it over when a form needs it.
    const form = ((formRef && !hitPoints?.fresh) ? await fromUuid(formRef) : null) as DyingActor | null;
    // shortcut: only the dropping hit is recorded on the form, not stopping damage the creature took earlier that turn
    // while in it; record each hit on the form if a regenerating host turns up.
    if ( form ) await recordStoppingDamage(form, entry);
    if ( form && await apply(form, consequenceOf(form, change, critical)) ) {
      if ( killed ) killed.push(form.uuid);
      else await settle(form);
    }
    await raise("form.dropped", actor, {formRef, died: !!form && isDead(form), ...((distance === null) ? {} : {distance})},
      "Wild Path | A form trigger failed");
  }

  /**
   * Damage outside an Action that dropped `actor` from above 0 to 0: its drop-to-0 rule (Relentless Endurance,
   * Relentless Rage, Undead Fortitude; zeroHpFor) may keep it up, against massive damage only one that also stops an
   * instant death (Death Ward). Its use is paid; a save is a
   * save-only authority Action on it, so the dice policy prompts its controller or rolls. True when it stayed up.
   */
  async function rescueAtZero(actor: DyingActor, change: DurabilityChange & Data, critical = false,
    definition: Data | null = null, spentWards: readonly unknown[] = []): Promise<boolean> {
    if ( !((Number(change.from) || 0) > 0) || ((Number(change.to) || 0) !== 0) ) return false;
    const massive = (Number(change.overflow) || 0) >= (Number(change.max) || 0);
    let system: Data;
    try { system = foundryActorSystemSnapshot(actor as never) as Data; } catch { return false; }
    // The damaging Action's definition, so a rule its outright kill bars (notOn killed) is passed over as in planning.
    const metadata = (change.metadata ?? {}) as {damageType?: string; damageResult?: {byDamageType?: Record<string, number>}; dropVerdict?: Data | null};
    const verdict = metadata.dropVerdict ?? null;
    // Damage that leaves its target at 1 Hit Point (`leaves-one`) does, whatever else could.
    const rule = (verdict?.leavesOne != null) ? {name: verdict.leavesOne, mode: "set", hitPoints: 1} as Data
      : zeroHpFor(actor as unknown as Data, system, {definition, instantDeath: massive, spentWards});
    if ( !rule ) return false;
    const byType = {...(metadata.damageResult?.byDamageType ?? {}), ...(metadata.damageType ? {[metadata.damageType]: 1} : {})};
    if ( (verdict?.leavesOne == null) && standsNoChance(rule, {critical, byType, verdict}) ) return false;
    const resolutionId = `zero-hp:${actor.uuid}:${++sequence}`;
    // Its use paid, by its payer (its effect's giver: `poolOf: "source"`), then the pools that changed raise `pool.changed`
    // (its use's last), not awaited.
    const payer = (!rule.payment?.payerRef || (rule.payment.payerRef === actor.uuid)) ? actor
      : await fromUuid(String(rule.payment.payerRef)) as DyingActor | null;
    if ( !payer ) return false;
    if ( rule.payment?.plan && await commitActorResourceMutationPlan(payer, rule.payment.plan) ) {
      void (globalThis as {game?: {wildpath?: {automation?: {raisePoolChanges?(options: Data): Promise<unknown>}}}}).game?.wildpath
        ?.automation?.raisePoolChanges?.({actor: payer, plans: [rule.payment.plan], key: resolutionId})
        ?.catch(error => logger.warn("Wild Path | A pool trigger failed", error));
    }
    let kept = rule.mode !== "save";
    if ( !kept ) {
      const dc = rule.dc ?? ((Number(rule.dcPlusDamage) || 0) + (Number(change.amount) || 0));
      const token = creatureToken(actor, game);
      const where = tokenSource(token);
      const state = await runAuthorityAction({coordinator, resolveAction, logger, senderUserId: game.user.id,
        resolutionId, label: String(rule.name ?? ""), actorRef: actor.uuid, source: where,
        target: {actorRef: actor.uuid, ...where}, definition: {schemaVersion: 1, id: "action:zero-hp-save", label: String(rule.name ?? ""),
          costs: {allOf: []}, save: {ability: rule.ability, dc: {value: dc}}}}) as Data | null;
      kept = ((state?.results as {saveResolution?: {successes?: unknown[]}} | undefined)?.saveResolution?.successes?.length ?? 0) > 0;
    }
    // Kept up at 1 is no healing: "can't regain Hit Points" (Chill Touch) doesn't stop it.
    if ( kept ) await (actor.update as (data: Data, options?: Data) => Promise<unknown>).call(actor, {"system.resources.health.value": rule.hitPoints},
      {wildpath: {notHealing: true}});
    // A ward from an effect (Death Ward) ends once it has kept its creature up.
    if ( kept && rule.effectUuid ) await ((await (globalThis as unknown as {fromUuid?(uuid: string): Promise<unknown>}).fromUuid?.(String(rule.effectUuid))) as {delete?(): Promise<unknown>} | null)?.delete?.();
    // A phase that kept it up (a mythic creature's) begins.
    if ( kept && rule.flag ) await beginPhase(actor as unknown as Data, rule);
    return kept;
  }

  /**
   * After an Action: each target whose health it changed, a critical hit counting as two failed saves at 0, and each it
   * gave the Dead condition (Divine Word; a Dead the GM toggles from the HUD is no Action's and stays a status), and each
   * its Exhaustion took to 6 (onEffectChanged left it to this Action). The uuids
   * of the creatures it killed (a `summon.fromKilled` Action raises them). Run once the Action has committed, so a
   * rolled-back Action kills no one. A completed reaction's comes with its state alone (afterChildCompleted).
   */
  async function afterResolution({options, state}: {options?: {targetActors?: unknown}; state?: Data}): Promise<string[]> {
    const killed: string[] = [];
    if ( !isActiveGM() ) return killed;
    await stabilizeTargets({options, state});
    const hits = ((state?.results as Data | undefined)?.attackResolution as {hits?: Array<{outcome?: string; target?: Data}>} | undefined)?.hits ?? [];
    const criticalRefs = hits.filter(hit => hit.outcome === "criticalHit").map(hit => refsOf(hit.target ?? {}));
    // Who failed its save, for a Trigger on the damage that asks (`failed-save`: a Helm of Brilliance).
    const failedRefs = (((state?.results as Data | undefined)?.saveResolution as {failures?: Array<{target?: Data}>} | undefined)?.failures ?? [])
      .map(result => refsOf(result.target ?? {}));
    const definition = (state?.actionDefinition as Data | undefined) ?? null;
    const failing = definition && {...definition, tags: [...((definition.tags as string[] | undefined) ?? []), "failed-save"]};
    const dropped = new Set<string>();
    // A ward one of its hits used is still on its creature (endEffectsAfterAction ends it), but answers no second hit.
    const spentWards = ((state?.results as {zeroHp?: Data[]} | undefined)?.zeroHp ?? []).filter(record => record.kept && record.effectUuid)
      .map(record => record.effectUuid);
    const stableAtZero = (state?.actionDefinition as {stableAtZero?: boolean} | undefined)?.stableAtZero === true;
    // Its user chose to knock out whom it drops: stable at 0 in 2014, at 1 Hit Point in 2024. An Action's own stableAtZero stays as written.
    const knockOut = !stableAtZero && ((state?.input as {context?: {knockOut?: boolean}} | undefined)?.context?.knockOut === true);
    for ( const entry of (state?.mutationPlans as Data[] | undefined) ?? [] ) {
      const givesDead = (entry.type === "conditionEffect") && (entry.conditionId === "dead") && ((Number(entry.levels) || 0) > 0);
      // Any condition it gave: onEffectChanged put the creature in exhaustedByAction if that took it to its death, and an
      // ability score lowered to 0 may be one (`fatal`: a Shadow's Draining Swipe).
      const condition = !givesDead && (entry.type === "conditionEffect");
      if ( !givesDead && !condition && !DAMAGE.has(String(entry.type)) && !HEALING.has(String(entry.type)) ) continue;
      if ( (entry.plan as Data | undefined)?.ok === false ) continue;
      const target = mutationTargetIdentity((entry.target ?? (entry.plan as Data | undefined)?.target ?? {}) as Data);
      const actor = await targetActor(options, target, entry);
      if ( condition ) {
        if ( actor && (exhaustedByAction.delete(actor.uuid) || drainedOut(actor)) && await apply(actor, {die: true}) ) killed.push(actor.uuid);
        continue;
      }
      if ( givesDead ) {
        // isDead already counts the committed status, so not `apply`; three failures mean it was dead already.
        if ( actor && (deathSavesOf(actor).failures < 3) ) {
          await die(actor);
          killed.push(actor.uuid);
        }
        continue;
      }
      if ( await afterPlans(actor, [entry], {critical: criticalRefs.some(refs => sameTargetRefs(refsOf(target), refs)),
        rescue: (entry.plan as Data | undefined)?.zeroHpUnchecked === true, spentWards, killed, dropped,
        apart: !options, definition: failedRefs.some(refs => sameTargetRefs(refsOf(target), refs)) ? failing : definition, resolutionId: (state?.id as string | undefined) ?? null,
        damagerRef: (state?.source as {actorRef?: string | null} | undefined)?.actorRef ?? null,
        kills: !!actor && killsAtZeroFor(state?.actionDefinition as Data | undefined, actor as unknown as Data),
        // A drop only the commit's rebase made (zeroHpUnchecked) is not one its whenDropped rows count, so not this either.
        stable: stableAtZero && ((entry.plan as Data | undefined)?.zeroHpUnchecked !== true), knockOut}) && actor ) killed.push(actor.uuid);
    }
    // After its own damage, whose drop to 0 starts the death saves over.
    killed.push(...await changeDeathSaves({options, state}));
    return killed;
  }

  /**
   * The creatures a completed Action's damage took from above 0 Hit Points to 0 and that lie there now, each once: one
   * kept up (Relentless Endurance, Death Ward) has Hit Points again. Read after afterResolution, which settles a
   * rescue and a death, and before a dead creature's Token leaves. An object (objectActorData) or a vehicle is no creature.
   * shortcut: a possessed body dropped (dropForm) counts for nobody, as its creature has its own Hit Points back; add
   * the body here if a table needs it.
   */
  async function droppedBy({options, state}: {options?: {targetActors?: unknown}; state?: Data}): Promise<DroppedCreature[]> {
    const dropped = new Map<string, DroppedCreature>();
    const dealt = new Map<string, {results: unknown[]; data: DamageFacts}>();
    if ( !isActiveGM() ) return [];
    const sourceRef = (state?.source as {tokenRef?: string | null} | undefined)?.tokenRef;
    const source = (sourceRef ? await fromUuid(String(sourceRef)) : null) as SidedToken | null;
    for ( const entry of (state?.mutationPlans as Data[] | undefined) ?? [] ) {
      const change = (entry.plan ?? entry) as DurabilityChange;
      if ( !DAMAGE.has(String(entry.type)) || ((entry.plan as Data | undefined)?.ok === false) ) continue;
      const target = mutationTargetIdentity((entry.target ?? (entry.plan as Data | undefined)?.target ?? {}) as Data) as Data;
      // What the whole Action dealt it, more than its Hit Points included: its other hits count, not only the one that dropped it.
      const key = String(target.tokenId ?? target.actorRef ?? "");
      const {results, data} = dealt.get(key) ?? {results: [], data: {damage: 0, damageByType: {}}};
      results.push(damageResultOf(entry));
      Object.assign(data, factsOf(results));
      dealt.set(key, {results, data});
      if ( !((Number(change.from) || 0) > 0) || ((Number(change.to) || 0) !== 0) ) continue;
      const actor = await targetActor(options, target, entry);
      if ( !actor?.uuid || dropped.has(actor.uuid) || (hitPoints(actor) > 0) ) continue;
      const details = actor.system.details as {type?: string; subtype?: string; threat?: number} | undefined;
      if ( (actor.type === "vehicle") || (details?.type === "object") ) continue;
      const token = creatureToken(actor, game);
      dropped.set(actor.uuid, {actorRef: actor.uuid, actorId: actor.id, tokenId: (target.tokenId as string | null | undefined) ?? token?.id ?? null,
        // The same object its later hits add to.
        data: Object.assign(data, {killed: isDead(actor), ...creatureFacts(actor, "target"),
          // ... whether it was an enemy of the Action's user, read before a dead creature's Token leaves.
          hostile: Boolean(source && token && tokensHostile(source, token as SidedToken, game as never)), size: token ? foundryTokenCreatureSize(token) as string : null,
          challenge: details?.threat ?? null})});
    }
    return [...dropped.values()];
  }

  /**
   * A `stabilize` Action (2024: Spare the Dying, or an ally's DC 10 Medicine check) makes each dying target stable:
   * three successes, no failures. A failed check withholds it, as it withholds the Action's effects.
   */
  async function stabilizeTargets({options, state}: {options?: {targetActors?: unknown} | undefined; state?: Data | undefined}) {
    const definition = state?.actionDefinition as {stabilize?: boolean} | undefined;
    const results = state?.results as {checkResolution?: {success?: boolean}; actionResult?: {context?: {targets?: Data[]}}} | undefined;
    if ( (definition?.stabilize !== true) || (results?.checkResolution?.success === false) ) return;
    for ( const target of results?.actionResult?.context?.targets ?? [] ) {
      const actor = await targetActor(options, mutationTargetIdentity(target) as Data, target);
      if ( !actor || isDead(actor) || !isDying(actor as Parameters<typeof isDying>[0]) ) continue;
      await actor.update({"system.deathSaves": {...STABLE}});
      await markStable(actor);
    }
  }

  /**
   * An Action's `deathSaves` (`{failures?, successes?, on?}`) on each creature at 0 Hit Points that makes death saves: with
   * a save, those that failed it (`on: "success"`: that made it), with an attack those it hit, however often, else its targets; a
   * failed check withholds it. The uuids of those it killed.
   */
  async function changeDeathSaves({options, state}: {options?: {targetActors?: unknown} | undefined; state?: Data | undefined}) {
    const definition = state?.actionDefinition as {deathSaves?: Parameters<typeof changedDeathSaves>[0] & {on?: string}} | undefined;
    const results = state?.results as {checkResolution?: {success?: boolean}} | undefined;
    if ( !isActiveGM() || !state || !definition?.deathSaves || (results?.checkResolution?.success === false) ) return [];
    const killed: string[] = [];
    const reached = new Set<string>();
    for ( const target of (rolledTargets as (...args: unknown[]) => unknown[])(state, definition, definition.deathSaves.on) as Data[] ) {
      const ref = mutationTargetIdentity(target) as Data;
      const actor = await targetActor(options, ref, target);
      if ( !actor || reached.has(actor.uuid) || !savesForDeath(actor) || (hitPoints(actor) > 0) ) continue;
      reached.add(actor.uuid);
      if ( await apply(actor, changedDeathSaves(definition.deathSaves, deathSavesOf(actor))) ) killed.push(actor.uuid);
    }
    return killed;
  }

  /**
   * Last in Combat's turn start: what follows from it for the dying (below), then a death in it settled, `died` being
   * one its condition damage brought earlier in it (`afterPlans`). Last, as removing a leaving Token and its Combatant
   * starts the next turn in Foundry, which must not happen while this one's steps still run on it.
   */
  async function onTurnStart({combatant, died=false}: {combatant?: Combatant | null; died?: boolean}) {
    const actor = combatant?.actor ?? null;
    const alive = !!actor && !isDead(actor);
    try {
      return await turnStart(combatant);
    } finally {
      if ( actor && isActiveGM() && (died || (alive && isDead(actor))) ) await settle(actor);
    }
  }

  /**
   * After its own `turn.ended` Triggers: the damage that stops one read at its turn end ("unless it has taken Fire damage
   * since its last turn": a Hydra's heads) has counted, and counts again from now.
   */
  async function onTurnEnd({combatant}: {combatant?: Combatant | null}) {
    const actor = combatant?.actor ?? null;
    if ( !actor || !isActiveGM() || !actor.flags?.wildpath?.damageTaken ) return;
    if ( regenerationsOf(actor).some(atTurnEnd) ) await actor.unsetFlag("wildpath", "damageTaken");
  }

  /** At the start of its turn a dying character (0 health, not stable, not dead) rolls its death save. */
  async function turnStart(combatant: Combatant | null | undefined) {
    const actor = combatant?.actor ?? null;
    if ( !actor || !isActiveGM() ) return null;
    const regenerations = regenerationsOf(actor);
    // One an Action's stableAtZero left stable lies at 0, whatever its own rule.
    const lies = actor.flags?.wildpath?.stableSince?.atZero === true;
    if ( regenerations.length ) {
      // "It dies only if it starts its turn with 0 Hit Points and doesn't regenerate": its Regeneration has run by now.
      if ( regenerations.some(rule => rule.data?.deferDeath) && !savesForDeath(actor) && !isDead(actor) && !lies
        && (hitPoints(actor) === 0) ) await die(actor);
      // The damage that stopped it counted for this turn start only; one read at its turn end clears there (onTurnEnd).
      if ( actor.flags?.wildpath?.damageTaken && regenerations.some(rule => !atTurnEnd(rule)) ) await actor.unsetFlag("wildpath", "damageTaken");
    }
    // One lying Unconscious at 0 that no longer makes death saves (a swayed swarm its piper's Player no longer controls)
    // dies as its turn starts, as it would have dropping to 0 then; a stable one (stableAtZero) lies there.
    if ( !savesForDeath(actor) && !isDead(actor) && hasCondition(actor, "unconscious")
      && (hitPoints(actor) === 0) && !lies ) await die(actor);
    if ( !savesForDeath(actor) || isDead(actor) ) return null;
    if ( hitPoints(actor) > 0 || (deathSavesOf(actor).successes >= 3) ) return null;
    // "It makes no death saves" while a `ResourceCap` of 0 on `deathSaves` lasts: it lies there, still hurt by damage.
    if ( (actor.system as {resourceCaps?: {deathSaves?: number}}).resourceCaps?.deathSaves === 0 ) return null;
    const token = combatant?.token ?? null;
    const dc = deathSaveDC();
    const label = game.i18n?.localize("WILDPATH.DYING.DeathSave") ?? "Death Saving Throw";
    const self = {actorRef: actor.uuid, ...tokenSource(token)};
    const state = await runAuthorityAction({coordinator, resolveAction, logger, senderUserId: game.user.id,
      resolutionId: `death-save:${actor.uuid}:${++sequence}`, label, actorRef: actor.uuid,
      source: tokenSource(token), target: self,
      definition: {schemaVersion: 1, id: "action:death-saving-throw", label, costs: {allOf: []}, tags: ["death-save"],
        save: {ability: "death", dc: {value: dc}}}}) as Data | null;
    const result = ((state?.results as Data | undefined)?.saveResolution as {results?: Array<{success?: boolean; automatic?: boolean;
      succeededInstead?: boolean; roll?: {die?: number; natural?: number; total?: number; naturalMinimum?: number} | null}>} | undefined)?.results?.[0];
    const roll = Number.isFinite(Number(result?.roll?.total ?? NaN)) ? result!.roll! : null;
    // Made to succeed (a test offer) or decided without a roll (a rule's automatic outcome): one plain success or failure.
    const decided = Boolean(result?.succeededInstead || result?.automatic);
    if ( !roll && !decided ) return null;
    // Its d20 as it counts (Trance of Order: a floored natural 1 is no double failure).
    const rolled = roll ? Math.max(Number(roll.die ?? roll.natural), Number(roll.naturalMinimum) || 0) : null;
    // One in its `critical-range` on death saves counts as a 20 (a Champion's Defy Death: 18).
    const natural = ((rolled !== null) && (rolled >= deathSaveCritical(actor))) ? 20 : rolled;
    const total = roll ? Number(roll.total) : null;
    const success = decided ? result!.success === true : (natural === 20) || ((natural !== 1) && (total! >= dc));
    const consequence = deathSaveResult({dc, ...(decided ? {natural: 0, total: success ? dc : 0} : {natural: natural!, total: total!}),
      deathSaves: deathSavesOf(actor)});
    // The save's own card is out by now, and reads "Failed save" for the third as for the first.
    if ( await apply(actor, consequence) ) await tellDeath(actor, token);
    // Its own Triggers on the save, once its outcome counts: what it rolled, and where that leaves it.
    const {successes, failures} = deathSavesOf(actor);
    await raise("deathSave.resolved", actor, {success,
      natural: roll ? Number(roll.die ?? roll.natural) : null, total, margin: (total === null) ? null : total - dc,
      successes, failures, stable: successes >= 3, died: consequence.die === true}, "Wild Path | A death save trigger failed");
    return consequence;
  }

  /** Everyone is told that a failed death save killed `actor`, by its name only where its Token is not hidden. */
  async function tellDeath(actor: DyingActor, token: unknown) {
    const {ChatMessage, foundry} = globalThis as unknown as {ChatMessage?: {create(data: Data): Promise<unknown>; getSpeaker(data: Data): unknown};
      foundry?: {utils: {escapeHTML(text: string): string}}};
    if ( !ChatMessage || !foundry ) return;
    const someone = game.i18n?.localize("WILDPATH.REACTIONS.Event.Someone") ?? "";
    const hidden = hiddenSpeaker(token as {hidden?: boolean} | null, someone);
    const name = hidden ? someone : ((token as {name?: string} | null)?.name ?? (actor as {name?: string}).name ?? "");
    await ChatMessage.create({speaker: hidden ?? ChatMessage.getSpeaker({actor, token}),
      content: `<p>${foundry.utils.escapeHTML(game.i18n?.format?.("WILDPATH.DYING.Died", {name}) ?? "")}</p>`});
  }

  /** A stable creature that has waited long enough regains 1 health and wakes (2024); one no longer dying stops waiting. */
  async function recoverIfDue(actor: DyingActor, now=worldTime()) {
    const since = actor.flags?.wildpath?.stableSince;
    if ( !since ) return false;
    if ( isDead(actor) || (hitPoints(actor) > 0) ) {
      await clearStable(actor);
      return false;
    }
    if ( !stableRecovered(since, now) ) return false;
    await apply(actor, {heal: 1, wake: true, deathSaves: {...RESET}});
    return true;
  }

  /** A rest's hours count toward a stable creature's wait (tables that do not advance world time still recover); any rest
   * is the hour that wakes one knocked out in 2024. */
  async function restHours(actor: DyingActor, hours: number) {
    const out = knockOutEffects(actor).map(effect => (effect as unknown as SourceEffect).id);
    if ( out.length ) await actor.deleteEmbeddedDocuments?.("ActiveEffect", out);
    const since = actor.flags?.wildpath?.stableSince;
    if ( !since ) return false;
    await actor.setFlag("wildpath", "stableSince", {...since, restHours: (Number(since.restHours) || 0) + hours});
    return recoverIfDue(actor);
  }

  /** World time moved on (the active GM): every stable creature that has waited long enough regains 1 health. */
  async function onWorldTime(now=worldTime()) {
    if ( !isActiveGM() ) return;
    const waits = (stored: {flags?: Record<string, any>}) => Boolean(stored.flags?.wildpath?.stableSince);
    for ( const actor of creaturesWithEffects(game, (delta, base) => waits(delta) || waits(base)) ) if ( waits(actor) ) await recoverIfDue(actor, now);
  }

  /**
   * A condition's death (diesOfExhaustion). One an Action this client is committing gave (its write's `wildpath.byAction`)
   * waits for that Action's afterResolution, so it dies among its killed and nothing leaves mid-Action.
   */
  async function onEffectChanged(effect: {system?: {type?: string; level?: number}; parent?: unknown},
    options: {wildpath?: {byAction?: boolean; rollback?: boolean}} | null = null, userId: string | null = null) {
    // A Dead an undone Action had removed is back: so is what onDeadEnded took from its Combatants.
    if ( isActiveGM() && (effect.system?.type === "dead") && options?.wildpath?.rollback ) await markDefeated(effect.parent as DyingActor, true);
    if ( !isActiveGM() || !diesOfExhaustion(effect) ) return;
    const actor = effect.parent as DyingActor;
    if ( (options?.wildpath?.byAction === true) && (userId === game.user.id) && actor?.uuid ) {
      exhaustedByAction.add(actor.uuid);
      return;
    }
    if ( await apply(actor, {die: true}) ) await settle(actor);
  }

  /** A creature whose last Dead condition ends (a revival's Action, or the GM) is dead no longer: its death saves start over
   * and its Combatants fight on. */
  async function onDeadEnded(effect: {system?: {type?: string}; parent?: unknown}) {
    const actor = effect.parent as DyingActor | null | undefined;
    if ( !isActiveGM() || (effect.system?.type !== "dead") || !actor?.effects || hasCondition(actor, "dead") ) return;
    if ( deathSavesOf(actor).failures >= 3 ) await actor.update({"system.deathSaves": {...RESET}});
    // Dead again meanwhile (its Action undone).
    if ( !hasCondition(actor, "dead") ) await markDefeated(actor, false);
  }

  /**
   * The creature a plan's target names: among the Actors its Action was planned on, else (a reaction's come without them)
   * its own Actor, or only its Token (an Opportunity Attack's).
   */
  async function targetActor(options: {targetActors?: unknown} | undefined, target: Data, entry: unknown) {
    const planned = lookupActor(options?.targetActors, target as never, entry as never,
      {selectValue: value => (value as {actor?: DyingActor} | null)?.actor ?? value}) as DyingActor | null;
    if ( planned ) return planned;
    const ref = target.actorRef ?? target.tokenRef ?? target.uuid;
    const document = (ref ? await fromUuid(String(ref)) : null) as {actor?: DyingActor | null} | DyingActor | null;
    return ((document as {actor?: DyingActor | null} | null)?.actor ?? document) as DyingActor | null;
  }

  return {onDeadEnded, afterResolution, droppedBy, afterPlans, dropToZero, onTurnStart, onTurnEnd, onEffectChanged, die, endAreas, settleDeaths, restHours, onWorldTime};
}
