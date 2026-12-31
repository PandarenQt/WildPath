import {actionDefinitionActivationCost, actionDefinitionFromAction, costsAtEvent, withItemCounts, runsUnaimed, usedDefinition} from "../helpers/action-definitions.mjs";
import {actionTags} from "../helpers/rule-elements.mjs";
import {poolChanges, resolveActorResourcePayment} from "../resolvers/resource-resolver.mjs";
import {foundryActorSystemSnapshot} from "./foundry-v14-actor-system-adapter.mjs";
import {commonAction, effectGroupKey} from "../helpers/common-actions.mjs";
import {AUTOMATION_EVENT_TYPES, createAutomationEvent, createTriggerDefinition, evaluateTrigger, hoursPassed, inRounds, reactionPolicyOf}
  from "../helpers/automation-events.mjs";
import {sunlightContext} from "./foundry-v14-sunlight.mjs";
import {environmentContext} from "./foundry-v14-environment.mjs";
import {effectSourceOutOfSight} from "./foundry-v14-fear.mjs";
import {beganIn, turnFacts} from "../helpers/combat.mjs";
import {evaluatePredicate} from "../helpers/predicates.mjs";
import {namedValues} from "../helpers/modifiers.mjs";
import {alliedTokens, enemiesWithin, tokenDistance, tokensAround} from "./foundry-v14-auras.mjs";
import {foundryAreaFootprint, foundryAreaTargetTokens} from "./foundry-v14-area-placement.mjs";
import {ineligibleTarget} from "./foundry-v14-senses.mjs";
import {carriedAction, conditionsFrom, effectGiverActor, effectsFrom, itemCounts, itemOfOwner, markedBy, ruleAttuned, shownName, sourceSuppressed, summonedOwners as summonedRuleOwners, unidentifiedName} from "../helpers/effect-sources.mjs";
import {durationSeconds} from "../helpers/combat-timeline.mjs";
import {combatantOf, combatOf, creatureToken, creatureTokens, deadCreature, firstTurnOf, holds, worldTimeOf, worthBuilding, type LazyToken, type StoredCreature} from "./foundry-v14-creature-tokens.mjs";
import {gmNotice, noticeText} from "../helpers/gm-notice.mjs";
import {ordinaryFailure, refusalMessage} from "../helpers/refusal-messages.mjs";
import {hiddenSpeaker} from "../helpers/entity-refs.mjs";
import {atCastLevel} from "../helpers/spellcasting.mjs";
import {configurationDeclined} from "../helpers/action-configuration.mjs";
import {enchantmentsOf} from "./foundry-v14-enchantments.mjs";
import {withEventNumbers} from "../helpers/value-expressions.mjs";
import {ownCharacterFirst, relatedCreature} from "../helpers/related-creatures.mjs";
import {tokensHostile} from "./foundry-v14-hostility.mjs";
import {foundryTokenCreatureSize} from "./foundry-v14-tactical-grid-adapter.mjs";
import {CREATURE_SIZE_ORDER} from "../helpers/grid-footprints.mjs";
import {pushable} from "../helpers/forced-movement.mjs";

type Data = Record<string, unknown>;
interface RuleElement {id?: string; type?: string; enabled?: boolean; data?: Data}
interface Owner {id: string; type?: string; name?: string; disabled?: boolean;
  system?: {active?: boolean; ruleElements?: readonly RuleElement[]; definition?: {id?: string}};
  flags?: {wildpath?: {elapsed?: Record<string, number>; source?: unknown; grantedBy?: string}}; update?(data: Data): Promise<unknown>}
interface AutomationActor {id: string; uuid: string; items?: Iterable<Owner>; effects?: Iterable<Owner>;
  testUserPermission?(user: unknown, level: string): boolean}
interface AutomationToken {id: string; hidden?: boolean; parent?: {id: string} | null}
type PlacedActor = AutomationActor & {isToken?: boolean; token?: AutomationToken | null;
  getDependentTokens?(options: {linked?: boolean; concreteOnly?: boolean}): AutomationToken[]};
interface QueryUser {id: string; query?(name: string, data: Data, options: {timeout: number}): Promise<unknown>}
interface Coordinator {resolveAuthorityAction(options: Data): Promise<{ok: boolean; duplicate?: boolean; state?: {status?: string}}>;
  tellUser?(options: {userId: string | null; resolutionId: string; reason: string}): Promise<unknown>}
type ResolveAction = (options: Data) => Promise<Data & {ok: boolean; reason?: string}>;
interface Logger {warn(...args: unknown[]): void}
/** A trigger acting around its creature: on each creature within `radius` feet, or (`on: "others"`) on another creature
 * whose own turn starts or ends there, or who drops to 0 Hit Points, dies or regains Hit Points there (OTHERS_EVENTS); or (`swallowed`) on each creature it has swallowed; or (`on: "swallowed"`, with
 * `threshold`) its regurgitating save after a swallowed creature's turn that cost it that many Hit Points; or (`condition`,
 * `from`) on each creature holding a condition from it (`from: "it"`: one it grapples), each it holds that condition from
 * (`"them"`: one grappling it), or both (`"either"`). `notSummoner` spares the creature that summoned it (`tokensAround`).
 * `anchor: "trigger-target"` centres its Emanation on its event's first target instead, that creature in it too unless
 * `includeAnchor` is false.
 * `includeSelf` puts its own creature among those it reaches (Inspiring Smite: "within 30 feet of yourself, which can
 * include you"). */
interface Around {radius?: number; affects?: string; on?: string; notSummoner?: boolean; swallowed?: boolean; threshold?: number;
  condition?: string; from?: string; anchor?: string; includeAnchor?: boolean; includeSelf?: boolean}
interface Placed {id: string; parent?: {id: string; tokens?: Iterable<Placed>} | null; actor?: (AutomationActor & {statuses?: Iterable<string>}) | null}

/**
 * The creatures a creature has swallowed (a Purple Worm's Swallow): on its scene, those with Total Cover it gave them,
 * as only a swallow does.
 */
const swallowedBy = (actor: AutomationActor, token: Placed | null): Placed[] => heldBy(actor, token, {condition: "coverTotal", from: "it"});

const summonedOwners = summonedRuleOwners as (actor: unknown) => Owner[];
const fromSource = conditionsFrom as (holder: unknown, source: unknown) => Record<string, boolean>;

/**
 * The creatures on its scene a condition binds to a creature (`around: {condition, from}`): those holding it from that
 * creature (`from: "it"`: grappled by it), those it holds it from (`"them"`: grappling it), or both (`"either"`). Only
 * an effect naming its source counts: a condition toggled by hand names nobody. Any other `from` (none, misspelled)
 * reaches nobody, never both ways.
 */
function heldBy(actor: AutomationActor, token: Placed | null, {condition, from}: {condition?: string; from?: string}): Placed[] {
  const key = String(condition);
  const byIt = ["it", "either"].includes(String(from)), byThem = ["them", "either"].includes(String(from));
  return [...(token?.parent?.tokens ?? [])].filter((other, index, all) => (other.id !== token?.id) && other.actor
    && ((byIt && fromSource(other.actor, actor)[key]) || (byThem && fromSource(actor, other.actor)[key]))
    // A linked creature with two Tokens here is still one creature.
    && (all.findIndex(entry => entry.actor === other.actor) === index));
}

/**
 * Whether a creature is immune to an Action for now (a success's "immune to this Fear Aura for 24 hours"): its Unaffected
 * rule, or the `metadata.immuneTo` mark effects converted before that rule still carry.
 */
const immuneTo = (actor: (AutomationActor & {unaffectingRule?(definition: Data): unknown}) | null | undefined, definition: Data) =>
  Boolean(actor?.unaffectingRule?.(definition)) || [...(actor?.effects ?? [])].some(effect => !effect.disabled
    && ((effect as {flags?: {wildpath?: {conditionEffect?: {metadata?: Data}}}}).flags?.wildpath?.conditionEffect?.metadata
      ?.immuneTo === definition.id));

/**
 * Whether an Action's `targeting` bars `other` from being its target, as a click's would be refused (the runtime's limits):
 * `notHostile`, `maxSize`, `maxSizeAboveSource` and `sourceCondition`, judged from `token`, its creature's.
 */
function barredTarget(definition: Data, token: Placed | null, other: Placed) {
  const {notHostile, maxSize, maxSizeAboveSource, sourceCondition} = (definition.targeting ?? {}) as Data;
  const size = (placed: Placed) => foundryTokenCreatureSize(placed as never) as string;
  const rank = (placed: Placed) => (CREATURE_SIZE_ORDER as readonly string[]).indexOf(size(placed));
  return (notHostile === true && tokensHostile(token as never, other as never))
    || (typeof maxSize === "string" && !pushable(size(other), maxSize))
    || (Number.isFinite(maxSizeAboveSource) && Boolean(token) && (rank(other) > rank(token!) + Number(maxSizeAboveSource)))
    || (typeof sourceCondition === "string" && !markedBy(other.actor, token?.actor, sourceCondition));
}

/**
 * Whether an Action from `token` acts on `other`, one of the creatures its area or `around` reaches (an aura Trigger's, a
 * used Emanation's): never a dead creature (but one whose death it answers, `dead`), one immune to the Action for now, nor one its `targeting` leaves out
 * (ineligibleTarget: "that can hear it"; barredTarget: "each ally").
 */
const actsOn = (definition: Data, token: Placed | null, dead=false) => (other: Placed) => (dead || !deadCreature(other.actor))
  && !immuneTo(other.actor as never, definition) && !barredTarget(definition, token, other)
  && !ineligibleTarget((definition.targeting as Data | undefined)?.eligible, other as never, token as never);

/** The query a Player's client uses to report an event on an Actor it owns to the active GM. */
export const AUTOMATION_QUERY = "wildpath.automationEvent";
// Events a client may report, with the only data the GM takes from it. The GM raises turn and initiative events itself.
const REPORTED_EVENTS: Record<string, (data: Data) => Data> = {
  "rest.completed": data => ({restType: ["shortRest", "longRest"].includes(String(data.restType)) ? data.restType : null})
};

const definitionFor = actionDefinitionFromAction as (item: Owner, options?: {readied?: boolean}) => {ok: boolean; definition?: Data | null};
const triggerDefinition = createTriggerDefinition as (options: Data) => Data;
const triggerMatches = evaluateTrigger as (trigger: Data, event: Data, context?: Data) => {ok: boolean};

/**
 * Whether its creature can pay for a Trigger's Action now (a pool spent until a Long Rest): the pipeline would only refuse
 * it, after asking its controller "you can" and its pick. A creature with no snapshot is left to the pipeline to refuse.
 */
function affordable(actor: AutomationActor, definition: Data, event: Data) {
  // Its Item counts as the authority will read them: a snapshot holds no Items, so they would count as none.
  definition = withItemCounts(definition, actor) as Data;
  const written = actionDefinitionActivationCost(definition) as {allOf?: unknown[]; anyOf?: unknown[]};
  if ( !written.anyOf && !written.allOf?.length ) return true;
  let actorSystem: unknown = null;
  try { actorSystem = foundryActorSystemSnapshot(actor as never); } catch { actorSystem = null; }
  // A cost worked out from the event (costsAtEvent: a spell's level) or its creature's pools is checked at that amount,
  // as the pipeline pays it.
  const costs = costsAtEvent(definition.costs, event, actorSystem as never);
  if ( costs === null ) return false;
  const cost = actionDefinitionActivationCost({...definition, costs}) as {allOf?: unknown[]; anyOf?: unknown[]};
  if ( !cost.anyOf && !cost.allOf?.length ) return true;
  if ( !actorSystem ) return true;
  return resolveActorResourcePayment({actorSystem, cost, action: {tags: actionTags(definition)}}).ok;
}
const automationEvent = createAutomationEvent as unknown as (options: Data) => Data;
/** The targeting keys that bar a creature from being an Action's target (foundryActionIntentToStagedOptions' limits). */
const TARGET_LIMITS = ["maxSizeAboveSource", "maxSize", "notHostile", "eligible", "notSelf", "sourceCondition"];

/**
 * The creatures an Action picking one in range as it runs (`targetChoice: {from: "creatures", range, notAllied?}`) is given
 * as its targets, so the pipeline's pick (chosenTarget) finds the one picked prepared like any target (its own save bonus
 * and controller included): those within `range` of `token`, never a Token the GM hides or a dead creature (which the pick
 * never offers: redirectCandidates), one its `targeting` leaves out (ineligibleTarget: "that can hear it"; barredTarget) or,
 * with `notAllied`, one of its creature's allies (alliedTokens: a used Action's "pick", Q148 default).
 */
function creaturesInRange(token: Placed | null, definition: Data): Placed[] {
  const choice = definition.targetChoice as {range?: number; notAllied?: boolean} | undefined;
  return (tokensAround(token as never, {radius: Number(choice?.range) || 0} as never) as Array<Placed & {hidden?: boolean}>)
    .filter(other => (other.hidden !== true) && !deadCreature(other.actor) && !barredTarget(definition, token, other)
      && !ineligibleTarget((definition.targeting as Data | undefined)?.eligible, other as never, token as never)
      && !(choice?.notAllied && alliedTokens(token as never, other as never)));
}
const {EFFECT_APPLIED, EFFECT_ENDED, GEAR_EQUIPPED, GEAR_ATTUNED, TIME_ELAPSED, POOL_CHANGED, ROUND_STARTED, ROUND_ENDED, TURN_STARTED, TURN_ENDED, CREATURE_DIED,
  CREATURE_DOWNED, HEALING_RECEIVED} = AUTOMATION_EVENT_TYPES as {ROUND_STARTED: string; ROUND_ENDED: string; TURN_STARTED: string; TURN_ENDED: string; CREATURE_DIED: string;
  CREATURE_DOWNED: string; HEALING_RECEIVED: string; GEAR_EQUIPPED: string; GEAR_ATTUNED: string; EFFECT_APPLIED: string; EFFECT_ENDED: string;
  TIME_ELAPSED: string; POOL_CHANGED: string};
const TURN_EVENTS = [TURN_STARTED, TURN_ENDED];
/** The events of another creature that `around.on: "others"` answers. */
const OTHERS_EVENTS = [...TURN_EVENTS, CREATURE_DIED, CREATURE_DOWNED, HEALING_RECEIVED];
// One time change runs an interval at most 24 times (that many chat cards); the rest of a larger jump is dropped. The
// areas adapter's world-time clock ticks under the same cap.
export const MAX_INTERVAL_RUNS = 24;

/**
 * The creatures world time passes for: every Token's creature (an unlinked Token's own synthetic Actor, a linked one's
 * world Actor) and every world Actor whose prototype is linked. A world Actor with an unlinked prototype is a template;
 * only its Tokens are in play, and they would inherit what it counted.
 */
export function worldCreatures<A extends object>(game: {actors?: Iterable<A>;
  scenes?: Iterable<{tokens?: Iterable<{actor?: A | null}>}>}): A[] {
  const creatures = new Set([...(game.actors ?? [])].filter(actor =>
    (actor as {prototypeToken?: {actorLink?: boolean}}).prototypeToken?.actorLink !== false));
  for ( const scene of game.scenes ?? [] ) for ( const token of scene.tokens ?? [] ) if ( token.actor ) creatures.add(token.actor);
  return [...creatures];
}

/**
 * The creatures a scan asks (worldCreatures), less those V14 has not built yet that carry nothing it looks for
 * (worthBuilding): by default an effect, stored on the Token or on the Actor it is made from.
 */
export function creaturesWithEffects<A extends object>(game: {actors?: Iterable<A>;
  scenes?: Iterable<{tokens?: Iterable<LazyToken & {actor?: A | null}>}>},
  carries: Parameters<typeof worthBuilding>[1] = (delta, base) => holds(delta.effects) || holds(base.effects)): A[] {
  return worldCreatures<A>({actors: game.actors ?? [], scenes: [...(game.scenes ?? [])].map(scene => ({tokens: [...(scene.tokens ?? [])]
    .filter(token => worthBuilding(token, carries))}))});
}

/** The event a Trigger's `data` answers. */
const triggerEvent = (data: Record<string, any>) => data.event ?? data.eventType ?? (data.match as Data | undefined)?.type;

/** A creature's effects, those on its Items too, built or only stored. */
const allEffects = ({items, effects}: StoredCreature) => [...(effects ?? []), ...[...(items ?? [])].flatMap(item => [...(item.effects ?? [])])];
/** Whether a creature has a Trigger on `type`, so one without costs no event. */
export const answersEvent = (actor: unknown, type: string) => [...((actor as AutomationActor | null)?.items ?? []), ...((actor as AutomationActor | null)?.effects ?? []), ...summonedOwners(actor)]
  .some(owner => [owner.system?.ruleElements ?? []].flat().some(rule => (rule?.type === "Trigger") && (triggerEvent(rule.data ?? {}) === type)));

/** Whether an Item or effect of this creature carries a `time.elapsed` Trigger (one a summoner gives is refused: SummonRules). */
const countsTime = (creature: StoredCreature) => [...(creature.items ?? []), ...allEffects(creature)].some(owner =>
  (owner.system?.ruleElements ?? []).some((element: Data) => (element.type === "Trigger") && (triggerEvent(element.data ?? {}) === TIME_ELAPSED)));
/** Whether an effect of this creature runs out, by time or at an event (`expiry`): V14 tracks those only once it has built the creature. */
const runsOut = (creature: StoredCreature) => allEffects(creature).some(effect => {
  const {value, expiry} = (effect._source ?? effect).duration ?? {};
  return (value != null) || Boolean(expiry);
});

/**
 * Its creature's active non-GM owner (whose character it is first), else null: who answers the choices of an Action the authority raises for it
 * (a turn, an initiative, a lasting area's trigger). With none given, the chooser (SOURCE_CONTROLLER) would take the first
 * active user it may ask, a GM listed first among them, and an Action with no initiator counts the authority as one.
 */
export function playerOf(game: {users?: {values?(): Iterable<{id: string; active?: boolean; isGM?: boolean}>}}, actor: AutomationActor) {
  return [...(game.users?.values?.() ?? [])].filter(user => user.active && !user.isGM && actor.testUserPermission?.(user, "OWNER"))
    .sort(ownCharacterFirst(actor))[0]?.id ?? null;
}

/** A Token's part of an authority Action's source or target: nothing for a creature without one on a Scene. */
export const tokenSource = (token: {id: string; parent?: {id: string} | null} | null | undefined) =>
  (token?.parent ? {tokenId: token.id, sceneId: token.parent.id} : {});

/**
 * Runs an Action the authority starts itself (a lasting area's effect, an automatic trigger) with one creature as
 * its only target, and waits for it to finish. Saves route to that creature's controller, as for any Action.
 * Returns the final state, or null when the Action could not start.
 * Its options beside the intent (`noCover`, `parentArea`, `item`, `ownUse`, `coverFrom`, `knockOut`) are the authority's own callers' only: the
 * transport never carries them from a client (multiplayer-authority.md "Authority-only run options").
 */
export async function runAuthorityAction({coordinator, resolveAction, senderUserId, resolutionId, definition, label,
  actorRef, source, target=null, targets=null, configuration=null, sourceEvent=null, initiatorUserId=null, noCover=false,
  holdsActor=false, item=null, ownUse=false, limits=false, parentArea=null, coverFrom=null, triggerIdentities=null, ancestry=null, knockOut=false,
  uuid=null, onFailure=null, logger=globalThis.console}: {
  coordinator: Coordinator; resolveAction: ResolveAction; senderUserId: string; resolutionId: string;
  /** The common action it is (`common:stand`), whose own ending of effects goes by it (endEffectsWhenEscaped). */
  uuid?: string | null;
  definition: Data; label: string; actorRef: string; source: Data; target?: Data | null; targets?: Data[] | null;
  configuration?: Data | null; sourceEvent?: Data | null; initiatorUserId?: string | null; logger?: Logger;
  /** A lasting area's or aura's own trigger (Q37), or a GM card's entry on creatures the GM chose: no cover against it. */
  noCover?: boolean;
  /** The Token on its creature's scene its cover is judged from instead of its creature's (an anchored burst's centre). */
  coverFrom?: string | null;
  /** The lasting area whose trigger runs it (`{sceneId, regionId}`): what its `push.out`, `fall` and `opens` read. */
  parentArea?: {sceneId: string; regionId: string} | null;
  /** The Triggers that brought about the Action it follows (its state's), so a `damage.applied` one never answers its damage. */
  triggerIdentities?: string[] | null;
  /** The resolutions a reaction it follows answered (that reaction's own `ancestry`): the effects it gives are theirs too
   * (`metadata.resolutionIds`), so the damage of the attack still going on neither ends nor repeats a save against them. */
  ancestry?: Data[] | null;
  /** Part of its creature's own Action (a drawn ray): that creature's next Action waits for it (Q27). */
  holdsActor?: boolean;
  /** The Item it runs for (a used Action Item, a Trigger's owner). When `definition` is that Item's own, the Action is that
   * Item: its id, its rules and its `flags.wildpath` `grantedBy` and `source` (its own Modifiers count, its gear is
   * checked, its spell's cast level is recorded). An inline Action (a Trigger's own) keeps its own identity. */
  item?: Owner | null;
  /** Its creature's own use of it (a drawn ray): Forbid, its gear equipped and attuned, ammunition and Charmed are checked
   * as for a click. Costs and `requires` stay skipped. */
  ownUse?: boolean;
  /** Its targeting's own limits kept (TARGET_LIMITS: Grapple's size, `eligible`, `notSelf`), so the authority refuses a
   * creature they bar as for a click (a used Action, `uses`); other callers apply theirs as they pick its targets. */
  limits?: boolean;
  /** Its user chose to knock out with the Action that used it: counts for a melee attack only. */
  knockOut?: boolean;
  /** Hears why it was refused or failed, in place of its user (an automatic Trigger's: tellFailure). */
  onFailure?: ((error: Data) => void) | null;
}) {
  // Several creatures at once (an aura's): one Action, one damage roll for all of them (2024). Or the creatures its
  // controller picks one of (`targetChoice`), each prepared as a target so the one picked rolls its own save.
  const targetRefs = targets?.length ? targets : [target];
  const one = (targetRefs.length === 1) || ["creatures", "around"].includes(String((definition.targetChoice as {from?: string} | undefined)?.from));
  // One that refines its targets (`targeting.refinementPolicy`: "six creatures of your choice beneath it") keeps that, and
  // its `count` as the most kept of those given; its minimum never asks for more creatures than are given. A count worked
  // out (a table by level, a modifier) stays written, worked out as for a click (targetingFromDefinition).
  const written = (definition.targeting ?? {}) as Data & {count?: unknown; refinementPolicy?: Data};
  const refining = written.refinementPolicy;
  const most = written.count || targetRefs.length;
  // Up to so many of the creatures it picks from (`targetChoice.count`).
  const picks = one ? Math.max(1, Math.min(Number((definition.targetChoice as {count?: number} | undefined)?.count) || 1, targetRefs.length)) : 1;
  const count = one ? picks : !refining ? targetRefs.length : (typeof most === "number") ? Math.min(most, targetRefs.length) : most;
  const cap = (typeof count === "number") ? count : targetRefs.length;
  const least = refining?.minSelections ?? count;
  const minimum = (typeof least === "number") ? Math.min(least, cap) : {type: "min", terms: [least, cap]};
  // A refinement that must keep every creature given (one entering alone, three under a six-creature storm) leaves its
  // player no choice, so it is not asked; one that may keep none (`minSelections: 0`) may spare them all, the Action
  // then completing on no one.
  const asks = Boolean(refining) && !((typeof minimum === "number") && (minimum >= targetRefs.length) && (refining?.instances == null));
  const own = Boolean(item) && (item?.system?.definition?.id === definition.id);
  const marks = own ? Object.fromEntries((["grantedBy", "source"] as const).filter(key => item?.flags?.wildpath?.[key] != null)
    .map(key => [key, item?.flags?.wildpath?.[key]])) : {};
  // Its targets are given, `targeting.eligible` already applied by its caller (the areas adapter, the dispatcher), unless it
  // keeps its `limits`. A pick's (`targetChoice.from: "creatures"`) are those its caller prepared: picked from those as an
  // automatic Trigger's `around` ones are, so none the authority left out (behind Total Cover, barred) is offered.
  const choice = definition.targetChoice as Data | undefined;
  const action = {id: own ? String(item?.id) : String(definition.id), uuid, type: "action", name: String(definition.label ?? label),
    system: {definition: {...definition,
      // Its damage is an area's though its targets are given (damageCauses).
      ...(parentArea ? {metadata: {...(definition.metadata as Data | undefined), fromArea: true}} : {}),
      ...((choice?.from === "creatures") ? {targetChoice: {...choice, from: "around"}} : {}),
      targeting: {...(limits ? Object.fromEntries(TARGET_LIMITS.filter(key => key in written).map(key => [key, written[key]])) : {}),
      type: (one && (picks === 1)) ? "single" : "multiple", required: !(asks && (minimum === 0)), count,
      ...(asks ? {refinementPolicy: {...refining, minSelections: minimum}} : {})}},
    ...(own ? {ruleElements: item?.system?.ruleElements ?? []} : {})},
    ...(Object.keys(marks).length ? {flags: {wildpath: marks}} : {})};
  // Its choices, when already made (a "you can" set to Always); otherwise the authority asks for them.
  // `noCover`, `parentArea`, `ownUse` and `item` beside the intent, never in it: only the authority's own callers give one,
  // and the transport would strip it. `item` is where its item rows find their `granting` Item (applyItemOutcomes).
  const asked = async () => resolveAction({intent: {actorRef, source, targetRefs, ...(configuration ? {configuration} : {})},
    senderUserId, action, ...(noCover ? {noCover} : {}), ...(parentArea ? {parentArea} : {}), ...(ownUse ? {ownUse} : {}),
    ...(item ? {item} : {}), ...(coverFrom ? {coverFrom} : {}), ...(knockOut ? {knockOut} : {})});
  // One that throws is a failure to tell too, where someone hears it; it then keeps no other Trigger from running.
  const intended = await (onFailure ? asked().catch(error => ({ok: false, reason: String((error as Error)?.message ?? error)}) as Awaited<ReturnType<ResolveAction>>) : asked());
  if ( !intended.ok ) {
    // Every creature it was given was left out (behind Total Cover, gone): its GM is told, as nothing else shows it.
    if ( intended.noTargets ) gmNotice("WILDPATH.NOTICE.AuthorityNoTargets", {name: String(definition.label ?? label)}, undefined, {logger});
    else {
      logger.warn("Wild Path | An automatic effect could not resolve", intended.reason ?? intended);
      onFailure?.({code: intended.code, reason: intended.reason});
    }
    return null;
  }
  // The event it answers (`sourceEvent`): a pick of its target (the pipeline's chosenTarget), a cost or restore worked out
  // from it (costsAtEvent, withResourceRestores).
  const resolved = (sourceEvent || triggerIdentities?.length || ancestry?.length) ? {...intended, options: {...((intended.options as Data | undefined) ?? intended),
    ...(sourceEvent ? {sourceEvent} : {}), ...(triggerIdentities?.length ? {triggerIdentities} : {}), ...(ancestry?.length ? {ancestry} : {})}} : intended;
  let finish: (state: unknown) => void = () => {};
  const finished = new Promise(resolve => { finish = resolve; });
  // On behalf of the user whose Action it follows (`initiatorUserId`), who answers its choices; else the authority's own.
  const hosted = await coordinator.resolveAuthorityAction({resolutionId, resolved, initiatorUserId, holdsActor, ...(onFailure ? {onFailure} : {}),
    onComplete: ({state}: {state: unknown}) => finish(state)});
  // An id already used is never run again, so nothing would finish it: never wait on one.
  if ( hosted.duplicate ) return hosted.state ?? null;
  const terminal = ["completed", "failed", "cancelled"].includes(String(hosted.state?.status));
  return (hosted.ok || terminal) ? await finished : hosted.state ?? {status: "failed"};
}

/** An Action makes a creature repeat the saves of `effectIds` now (`ends.instead.repeatSave`). */
const SAVE_NOW = "save.now";

/** The turn boundary each repeated save waits for. */
const REPEAT_SAVE_EVENTS: Record<string, string> = {"turn.ended": "turnEnd", "turn.started": "turnStart"};

interface RepeatSaveEffect {id: string; name?: string; disabled?: boolean; statuses?: Iterable<string>;
  flags?: {wildpath?: {conditionEffect?: {sourceRef?: string | null; metadata?: Data}; repeatTally?: RepeatTally}}}

/** The successes and failures a counted repeated save has had so far (`flags.wildpath.repeatTally` on each of its effects). */
interface RepeatTally {successes?: number; failures?: number}

/**
 * The saves a creature repeats at this turn boundary (2024 Hold Person: "At the end of each of its turns, the target
 * repeats the save, ending the spell on itself on a success"), or as it takes damage (`damage.taken`, `onDamage`:
 * Dominate Person): one per Action, source and save (ability and DC), with every effect that save ends. Each effect stored its save
 * (`metadata.repeatSave`: timing, onDamage, ability, DC) when it was applied. The damage of the Action that gave an effect,
 * or that a reaction giving it answered (`resolutionId`, named in its `metadata.resolutionIds`), repeats nothing, as it
 * ends no `endsWhen: "damaged"` effect. One with a `when` (Fear: only out of its giver's sight) is repeated only while that
 * predicate holds on `facts` of its effect; `damageFrom: "others"`, not for damage its giver dealt (a Harpy's song), `"giver"`, only for that (Sympathy). An Action may ask for the saves of `now` (effect ids) at once, whatever their timing.
 */
export function repeatSaveGroups(effects: Iterable<RepeatSaveEffect>, eventType: string, resolutionId: unknown = null,
  facts: (effect: RepeatSaveEffect) => Data = () => ({}), now: readonly string[] | null = null) {
  const timing = REPEAT_SAVE_EVENTS[eventType];
  const damaged = eventType === "damage.taken";
  const groups = new Map<string, {key: string; name: string; ability: string; dc: number; effectIds: string[]; against: string[]; giverRef: string | null;
    tags: string[]; damage?: Data[]; successes?: number | undefined; failures?: number | undefined; failed?: Data[]; persists?: boolean; tally?: RepeatTally | undefined}>();
  if ( !timing && !damaged && !now ) return [];
  for ( const effect of effects ) {
    const flag = effect.flags?.wildpath?.conditionEffect;
    const repeat = flag?.metadata?.repeatSave as {timing?: string; onDamage?: boolean; ability?: string; dc?: number; tags?: string[];
      damage?: Data[]; successes?: number; failures?: number; failed?: Data[]; persists?: boolean; when?: Data; damageFrom?: string} | undefined;
    // A suppressed effect (sourceSuppressed: a spell inside an Antimagic Field) is not saved against while it is.
    if ( damaged && resolutionId && ((flag?.metadata?.resolutionIds ?? []) as unknown[]).includes(resolutionId) ) continue;
    if ( effect.disabled || !repeat || (now ? !now.includes(effect.id) : damaged ? (repeat.onDamage !== true) : (repeat.timing !== timing)) || !repeat.ability
      || !Number.isFinite(Number(repeat.dc)) || sourceSuppressed(effect)
      || (!now && repeat.when && !evaluatePredicate(repeat.when as never, facts(effect)).ok)
      || (damaged && repeat.damageFrom && ((repeat.damageFrom === "giver") !== Boolean(facts(effect).damagedByGiver))) ) continue;
    // Rows of one Action with saves of their own (a row's own repeatSave ability or DC) are saves of their own.
    const key = `${effectGroupKey(effect)}|${repeat.ability}|${Number(repeat.dc)}`;
    // A save its creature's damage brought is tagged so (`repeat:damaged`: Hideous Laughter's Advantage on it).
    const group = groups.get(key) ?? {key, name: String(effect.name ?? ""), ability: repeat.ability, dc: Number(repeat.dc), effectIds: [],
      against: [], giverRef: flag?.sourceRef ?? null, tags: [...(Array.isArray(repeat.tags) ? repeat.tags.filter(tag => typeof tag === "string") : []),
        ...(damaged ? ["repeat:damaged"] : [])]};
    group.effectIds.push(effect.id);
    // What a failure deals (Phantasmal Killer's Psychic damage again), from the first of its effects that says. Never on a
    // save its damage brought: that damage would bring the save again, and again on each failure.
    if ( !damaged && Array.isArray(repeat.damage) && repeat.damage.length ) group.damage ??= repeat.damage;
    // Its tally (tallyRepeatSave), from the first of its effects that says: the counts that end it, what its last failure
    // gives, and the successes and failures so far.
    if ( Number.isInteger(repeat.successes) ) group.successes ??= repeat.successes;
    if ( Number.isInteger(repeat.failures) ) group.failures ??= repeat.failures;
    if ( Array.isArray(repeat.failed) && repeat.failed.length ) group.failed ??= repeat.failed;
    if ( repeat.persists === true ) group.persists = true;
    group.tally ??= effect.flags?.wildpath?.repeatTally;
    // The conditions it ends, which the save is against (Antitoxin: Advantage on saves to end Poisoned).
    for ( const status of effect.statuses ?? [] ) if ( !group.against.includes(status) ) group.against.push(status);
    groups.set(key, group);
  }
  return [...groups.values()];
}

type RepeatSaveGroup = ReturnType<typeof repeatSaveGroups>[number];

/** What a definition does to its own user alone (`appliesTo: "source"`), no save or damage of its targets'; null when it does nothing to it. */
function onItself(definition: Data): Data | null {
  const {save: _save, attack: _attack, damage: _damage, healing: _healing, ...rest} = definition;
  const effects = ((definition.effects as Data[] | undefined) ?? []).filter(effect => effect.appliesTo === "source");
  return effects.length ? {...rest, effects} : null;
}

/** The cost-free Action a repeated save is rolled as (a repeatSaveGroups group); a success ends the group's effects. */
export function repeatSaveDefinition(group: RepeatSaveGroup) {
  // Its Action's tags (`spell`), so the repeated save is against a spell too (Magic Resistance), and its giver, as the
  // Action runs as the saving creature: `save.sourceType` is the giver's (Protection from Evil and Good). It casts none (`followUp`).
  return {schemaVersion: 1, id: `action:repeat-save:${group.key}`, label: group.name, costs: {allOf: []}, metadata: {followUp: true},
    ...(group.tags.length ? {tags: group.tags} : {}), save: {ability: group.ability, dc: {value: group.dc}, ...(group.against.length ? {against: group.against} : {}),
    ...(group.giverRef ? {giverRef: group.giverRef} : {})}};
}

/**
 * The damage a failed repeat deals (`repeatDamage`), as an Action of its own run after the save fails, or null. It is
 * untagged, as a condition's damage (Bleeding) or an effect's Trigger (Ensnaring Strike) is: it runs as the saving
 * creature, so its save's tags (`spell`, `school:evocation`) would give it that creature's own spell-damage rules
 * (Empowered Evocation, Elemental Adept) on damage it takes.
 */
export function repeatDamageDefinition(group: RepeatSaveGroup) {
  return group.damage?.length ? {schemaVersion: 1, id: `action:repeat-damage:${group.key}`, label: group.name, costs: {allOf: []}, metadata: {sourceless: true},
    damage: group.damage.map(({saveOutcomePolicy: _policy, ...component}) => component)} : null;
}

/**
 * One more repeated save on a group's tally (2024 Burnt Othur Fumes: "After three successful saves, the poison ends";
 * Prismatic Spray's Indigo: three successes end it, three failures petrify): its new tally and whether it ends now. With
 * no counts it ends on its first success, as a plain repeated save does; `failures` unset never ends it on failures.
 * The successes and failures needn't be consecutive.
 */
export function tallyRepeatSave(group: Pick<RepeatSaveGroup, "successes" | "failures" | "tally">, saved: boolean) {
  const tally = {successes: (Number(group.tally?.successes) || 0) + (saved ? 1 : 0), failures: (Number(group.tally?.failures) || 0) + (saved ? 0 : 1)};
  const ends = saved ? (tally.successes >= (group.successes ?? 1)) : ((group.failures != null) && (tally.failures >= group.failures));
  return {tally, ends};
}

/**
 * What its creature gets as its repeated save's last failure ends it (`failed`: Indigo's Petrified), as a cost-free
 * Action on itself, untagged as repeatDamageDefinition's is; null for none.
 */
export function repeatFailedDefinition(group: RepeatSaveGroup) {
  return group.failed?.length ? {schemaVersion: 1, id: `action:repeat-failed:${group.key}`, label: group.name, costs: {allOf: []},
    effects: group.failed} : null;
}

/**
 * Its creature's Action Item whose definition has this id (a Trigger's `actionId`, an option's `useAction`), or which has
 * this Item id (a stored cast's `action`).
 */
const actionItemOf = (items: Owner[], id: unknown) => items.find(entry => (entry.type === "action")
  && ((entry.system?.definition?.id === id) || (entry.id === id)));

/** The query a GM's client uses to have the active GM release a stored cast (releaseStored). */
export const RELEASE_QUERY = "wildpath.releaseStored";

/**
 * The cast an effect holds for a later release (`storedCast` on its custom effect definition: Contingency's spell), as
 * bound when it was applied: `{action: <Item id>, level: 0-9}`; null for an effect with none, or with a `{{token}}` its
 * casting never bound, or a spell its creature readied, which it casts itself (readiedCast).
 */
export function storedCastOf(effect: unknown): {action: string; level: number} | null {
  if ( (effect as {statuses?: Set<string>} | null)?.statuses?.has?.("readied") ) return null;
  const stored = (effect as {flags?: {wildpath?: {conditionEffect?: {definition?: {storedCast?: {action?: unknown; level?: unknown}}}}}} | null)
    ?.flags?.wildpath?.conditionEffect?.definition?.storedCast;
  const level = stored?.level;
  return ((typeof stored?.action === "string") && stored.action && Number.isInteger(level) && (Number(level) >= 0) && (Number(level) <= 9))
    ? {action: stored.action, level: Number(level)} : null;
}

/**
 * What releasing a stored cast is called, as a lang key and its data: the spell and, cast at a level of 1 or more, that
 * level ("Release Cure Wounds at level 2"; a cantrip is "Release Light"). The release prompt and the sheet's button say it.
 */
export function storedReleaseLabel(name: string, level: number | null): {label: string; labelData: {name: string; level?: number}} {
  return ((level ?? 0) > 0) ? {label: "WILDPATH.STORED.ReleaseAt", labelData: {name, level: level!}}
    : {label: "WILDPATH.STORED.Release", labelData: {name}};
}

/**
 * The "Release / Not now" choice put before a stored cast's own choices (Q133 default: Not now keeps the stored cast).
 * Its "decline" makes the Action do nothing (action-configuration's `decline`).
 */
const releaseChoice = (label: string, name: string, level: number | null) => ({id: "release", type: "option", label, required: true,
  defaultValue: "use", options: [{id: "use", value: "use", ...storedReleaseLabel(name, level)},
  {id: "decline", label: "WILDPATH.STORED.NotNow", value: "decline"}], effects: [{type: "decline"}]});

/**
 * The Token an anchor word names (docs/architecture/targeting.md "Anchors"): its own creature's for `self`, the event's
 * first target's for `trigger-target`; null when that one is gone from the scene, or for a word it does not know.
 */
function anchorToken<T extends Placed>(anchor: string, token: T | null, sceneTokens: T[], eventTarget: string): T | null {
  if ( anchor === "self" ) return token;
  if ( anchor === "trigger-target" ) return sceneTokens.find(other => other.id === eventTarget) ?? null;
  return null;
}

/** A creature's Tokens on a scene as an authority Action's targets. */
const placedTargets = (list: Placed[], sceneId?: string) => list.map(other => ({actorRef: other.actor?.uuid ?? null, tokenId: other.id, sceneId}));

/**
 * A Trigger's measure of its related creatures (related-creatures.mjs `distanceTo`): the feet from `token` to a creature's
 * nearest Token on its Scene (tokenDistance), undefined with none there ("starts its turn more than 30 feet away from you").
 */
function distanceFrom(token: Placed | null) {
  return (actor: unknown): number | undefined => {
    const distances = token?.parent ? (creatureTokens as (actor: unknown) => Placed[])(actor).filter(other => other.parent?.id === token.parent?.id)
      .map(other => tokenDistance(token as never, other as never)).filter((feet): feet is number => Number.isFinite(feet)) : [];
    return distances.length ? Math.min(...distances) : undefined;
  };
}

/**
 * The legacy `giver` an effect's Trigger sees (`giver.statuses.<status>`, `giver.distance`), as Items converted before the
 * `related` predicate carry it (Pipes of the Sewers' Swayed): its related giver (relatedCreature) and the same measure, or
 * null with none. New data reads `{related: {creature: "giver", predicate}}`.
 */
export function giverFacts(owner: Owner, token: Placed | null) {
  const giver = (relatedCreature as (creature: string, context: Data) => (AutomationActor & {statuses?: Iterable<string>}) | null)("giver", {owner});
  if ( !giver?.uuid ) return null;
  const distance = distanceFrom(token)(giver);
  return {statuses: Object.fromEntries([...(giver.statuses ?? [])].map(status => [status, true])),
    ...((distance === undefined) ? {} : {distance})};
}

/**
 * An Actor's automatic triggers that answer `event`: `Trigger` RuleElements of kind `automation` (the default) on
 * its active Items and enabled effects and those its summoner's rules give it (summonedOwners), or on `owners` alone when
 * given (an effect that just ended: only its own).
 * Condition effects answer through their own lifecycle and are skipped. The Action is the trigger's inline `action`,
 * the Item itself when it is an Action, or the Action Item `actionId` names. Identical Triggers count once: of several
 * Items answering with a Trigger of the same rule id and the same `data` (one item's Trigger copied onto each of its
 * Action Items, as its pool's GrantResource is), only the first does, as identical grants make one pool
 * (getGrantedResources). Effects are not merged: two casters' identical effects each answer.
 */
export function automationTriggers(actor: AutomationActor, event: Data, context: Data = {}, owners: Owner[] | null = null,
  token: Placed | null = null) {
  const items = [...(actor.items ?? [])];
  // Not one a Suppress rule of its creature silences (itemCounts, sourceSuppressed: an Antimagic Field).
  const summoned = owners ? [] : summonedOwners(actor);
  const answering = owners ?? [...items.filter(item => itemCounts(item, actor)), ...summoned,
    ...[...(actor.effects ?? [])].filter(effect => !effect.disabled && (effect.type !== "condition") && !sourceSuppressed(effect, actor))];
  const health = (actor as {system?: {resources?: {health?: {value?: number; max?: number}}}}).system?.resources?.health;
  const damaged = Number(health?.value) < Number(health?.max);
  const answered = new Set<string>();
  return answering.flatMap(owner => (owner.system?.ruleElements ?? []).flatMap((element, index) => {
    const data = element.data ?? {};
    if ( (element.type !== "Trigger") || (element.enabled === false) || !ruleAttuned(element, owner)
      || ((data.kind ?? data.triggerKind ?? "automation") !== "automation") ) return [];
    const type = triggerEvent(data);
    if ( !type || ((type === event.type) && data.rounds && !inRounds(data.rounds, (event.data as Data | undefined)?.round)) ) return [];
    // An id-less rule is told apart by its place, as normalizeRuleElementDefinition names it.
    const elementId = String(element.id ?? `Trigger:${index}`);
    const trigger = triggerDefinition({id: `automation:${actor.id}:${owner.id}:${elementId}`, event: type,
      match: data.match ?? {}, predicate: data.triggerPredicate ?? data.eventPredicate ?? data.predicate ?? null});
    // Predicates also see the creature (`actor.system.resources.health.value`: Regeneration needs 1 Hit Point), the Item
    // or effect carrying the Trigger (`owner.system.attunement`: a ring that works only attuned), whether its creature
    // is missing Hit Points (`damaged`: an interval's healing stops once it is full), whether it stands in sunlight
    // (`inSunlight`: a Vampire's) and what place it stands in (`environment.runningWater`: a Vampire's Running Water).
    // Its `related` parts measure how far their creature stands (`distanceTo`); the legacy `giver` (giverFacts) is worked
    // out only once its event matches (evaluateTrigger reads the context then).
    if ( !triggerMatches(trigger, event, {actor, owner, damaged, ...context, distanceTo: distanceFrom(token),
      get giver() { return giverFacts(owner, token); }}).ok ) return [];
    const actionItem = owner.type === "action" ? owner : actionItemOf(items, data.actionId);
    const definition = (data.action ? (carriedAction as (action: unknown, owner: unknown) => Data)(data.action, owner) : null) ?? (actionItem ? definitionFor(actionItem).definition : null);
    const policy = (reactionPolicyOf as (item: unknown) => string)(owner);
    // Checked once it answers, so a copy whose own owner fails its predicate (unattuned) leaves the next copy to answer.
    // A copy runs the same Action: the Action Item it runs (its own, or `actionId`'s) is part of it unless that is inline.
    // Copies of one aura are told apart already (bestAuraCopies).
    const copy = (element.id && (items.includes(owner) || (summoned.includes(owner) && (owner.type !== "aura-rules"))))
      ? `${element.id}:${data.action ? "" : actionItem?.id ?? ""}:${JSON.stringify(data)}` : null;
    // One its Item's Never skips (a "you can" its callers leave out) claims nothing, so the next copy answers.
    const never = (policy === "never") && ((definition?.configuration ?? []) as Data[]).some(choice => choice.id === "use");
    if ( definition && copy && !never ) {
      if ( answered.has(copy) ) return [];
      answered.add(copy);
    }
    // Its Item's reaction setting (Always, Never, Ask) answers a "you can" (`use`) choice. `around` (`{radius, affects}`):
    // it acts on each creature in its creature's Emanation instead of on its creature.
    // `every` (`{value, units}`): a `time.elapsed` Trigger's interval, in seconds, its carry kept under `carryKey` (no
    // dots: a flag path would nest at them).
    // The event's own numbers (the damage a hit dealt) are written into its Action (withEventNumbers).
    return definition ? [{id: String(trigger.id), definition: withEventNumbers(definition, event) as Data, label: unidentifiedName(itemOfOwner(owner)) ?? owner.name ?? String(definition.label ?? ""),
      policy, around: (data.around as Around | undefined) ?? null,
      // `runsFor`: the Item its Action runs for (runAuthorityAction's `item`), the Action Item it names or else its owner.
      owner, runsFor: actionItem ?? owner, carryKey: elementId.replaceAll(".", "-"), every: durationSeconds(data.every as Data | undefined),
      // `at`: the hour of the day a `time.elapsed` Trigger runs at instead.
      at: Number.isInteger(data.at) ? Number(data.at) : null,
      // `actsFor`: the related creature (RELATED_CREATURES) its Action runs as instead of its own (dispatch).
      actsFor: (typeof data.actsFor === "string") ? data.actsFor : null,
      // `endsEffect`: an effect's Trigger ends that effect as it fires, before its Action runs (dispatch).
      endsEffect: data.endsEffect === true}] : [];
  }));
}

type SuffocatingActor = AutomationActor & {system?: {abilities?: {fortitude?: {value?: number}}};
  toggleCondition?(type: string, options: {levels: number}): Promise<unknown>;
  getConditionImmunities?(giver?: unknown): string[]};
interface SuffocatingEffect {disabled?: boolean; statuses?: Set<string>; parent?: unknown; system?: {ruleElements?: ReadonlyArray<{id?: string}>};
  update?(data: Data): Promise<unknown>;
  flags?: {wildpath?: {breathLeft?: number; exhaustionGained?: number}}; setFlag?(scope: string, key: string, value: unknown): Promise<unknown>}

/** 2014: out of breath, "it can't regain hit points or be stabilized until it can breathe again" (on its suffocating effect). */
const OUT_OF_BREATH = {schemaVersion: 1, id: "out-of-breath", type: "ResourceCap", label: "out-of-breath",
  data: {resources: ["healing", "stabilizing"], maximum: 0}};

/** The effects being let go of (breatheFreely): another change to the creature meanwhile gives nothing back twice. */
const RELEASING = new WeakSet<object>();

/**
 * What suffocating cost a creature that can breathe is given back, and its out-of-breath cap lifted; the first effect it
 * can't breathe through, if any: one in water and in smoke at once may still choke on the smoke. Read as its turn ends and
 * as its effects and Items change (onBreathChanged).
 */
async function breatheFreely(actor: SuffocatingActor, token: AutomationToken | null) {
  let effect: SuffocatingEffect | undefined;
  for ( const entry of [...(actor.effects ?? [])] as SuffocatingEffect[] ) {
    if ( entry.disabled || !entry.statuses?.has?.("suffocating") || !entry.setFlag || RELEASING.has(entry) ) continue;
    const immune = actor.getConditionImmunities?.(() => effectGiverActor(entry as never)) ?? [];
    if ( !immune.includes("suffocating") && !(immune.includes("drowning")
      && (entry.statuses.has("drowning") || (environmentContext(token as never).environment?.water === true))) ) {
      effect ??= entry;
      continue;
    }
    RELEASING.add(entry);
    try {
      await breatheAgain(entry);
      if ( entry.flags?.wildpath?.exhaustionGained ) await entry.setFlag("wildpath", "exhaustionGained", 0);
      if ( entry.flags?.wildpath?.breathLeft != null ) await entry.setFlag("wildpath", "breathLeft", null);
      const rules = entry.system?.ruleElements ?? [];
      if ( rules.some(rule => rule.id === OUT_OF_BREATH.id) ) await entry.update?.({"system.ruleElements": rules.filter(rule => rule.id !== OUT_OF_BREATH.id)});
    } finally {
      RELEASING.delete(entry);
    }
  }
  return effect;
}

/**
 * How many of its turns a creature holds its breath: 1 + its Constitution modifier minutes and those its rules add (`breath`
 * Modifiers), 30 seconds at least, times their factors (`breath.multiplier`), and never under the minutes one sets (`breath.minimum`).
 */
function breathTurns(actor: SuffocatingActor) {
  const minutes = 1 + Math.floor(((Number(actor.system?.abilities?.fortitude?.value) || 10) - 10) / 2)
    + namedValues(actor, "breath").reduce((sum, value) => sum + value, 0);
  const factor = namedValues(actor, "breath.multiplier").reduce((product, value) => product * value, 1);
  return Math.max(Math.floor(Math.max(10 * minutes, 3) * factor), ...namedValues(actor, "breath.minimum").map(value => Math.floor(10 * value)), 0);
}

/**
 * 2024 Suffocating: a creature holds its breath for 1 + its Constitution modifier minutes (30 seconds at least; breathTurns), counted
 * in its turns (`flags.wildpath.breathLeft` on its `suffocating` effect); out of breath, it gains a level of Exhaustion at
 * the end of each of its turns (`exhaustionGained`). One that needs no air (`ConditionImmunity` to `suffocating`) does
 * neither, nor one that breathes water (to `drowning`) while its Token stands in water or the effect is a drowning one (a
 * `drowning` status); what suffocating cost it before then is given back.
 *
 * 2014 (`dropToZero`, the dying adapter's): out of breath, it lasts its Constitution modifier in turns more (1 at least,
 * `breathLeft` counting on below 0), then drops to 0 Hit Points instead, and again at each turn's end it is back up.
 */
export async function suffocate(actor: SuffocatingActor, token: AutomationToken | null = null,
  dropToZero: ((actor: never) => Promise<unknown>) | null = null) {
  const effect = await breatheFreely(actor, token);
  if ( !effect?.setFlag ) return false;
  const fortitude = Math.floor(((Number(actor.system?.abilities?.fortitude?.value) || 10) - 10) / 2);
  const breath = effect.flags?.wildpath?.breathLeft ?? breathTurns(actor);
  if ( breath > 0 ) {
    await effect.setFlag("wildpath", "breathLeft", breath - 1);
    return false;
  }
  if ( dropToZero ) {
    if ( (1 - breath) < fortitude ) {
      await effect.setFlag("wildpath", "breathLeft", breath - 1);
      return false;
    }
    const rules = effect.system?.ruleElements ?? [];
    if ( !rules.some(rule => rule.id === OUT_OF_BREATH.id) ) await effect.update?.({"system.ruleElements": [...rules, OUT_OF_BREATH]});
    await dropToZero(actor as never);
    return true;
  }
  await actor.toggleCondition?.("exhaustion", {levels: 1});
  await effect.setFlag("wildpath", "exhaustionGained", (effect.flags?.wildpath?.exhaustionGained ?? 0) + 1);
  return true;
}

/** "When it can breathe again, it removes all levels of Exhaustion it gained from suffocating" (2024). */
export async function breatheAgain(effect: SuffocatingEffect) {
  const gained = Number(effect.flags?.wildpath?.exhaustionGained) || 0;
  const actor = effect.parent as SuffocatingActor | null;
  if ( gained && effect.statuses?.has?.("suffocating") ) await actor?.toggleCondition?.("exhaustion", {levels: -gained});
}

/**
 * The general automation dispatcher: an event on a creature (its turn starts or ends, it rolls initiative, it
 * finishes a rest) runs each of its automatic triggers as an authority Action on that creature. Only the active
 * GM dispatches; another client reports a rest through a user query, which the GM accepts for an owned Actor.
 */
export function createFoundryAutomationDispatcher({game, coordinator, resolveAction, logger=globalThis.console,
  fromUuid=null, dropToZero=null, restEnded=null}: {
  game: {user: {id: string}; users?: {activeGM?: QueryUser | null; values?(): Iterable<{id: string; active?: boolean; isGM?: boolean}>};
    actors?: Iterable<PlacedActor>;
    scenes?: Iterable<{tokens?: Iterable<{actor?: PlacedActor | null}>}>};
  coordinator: Coordinator; resolveAction: ResolveAction; logger?: Logger;
  fromUuid?: ((uuid: string) => Promise<unknown> | unknown) | null;
  /** The dying adapter's: a creature out of breath in a 2014 world (suffocate). */
  dropToZero?: ((actor: never) => Promise<unknown>) | null;
  /** The temporary Items': what lasts until this rest goes before the rest's own Triggers give anew. */
  restEnded?: ((actor: {uuid: string}, restType: unknown) => Promise<unknown>) | null;
}) {
  let sequence = 0;
  // A swallower's Hit Points as each creature it swallowed starts its turn (`on: "swallowed"`), by swallower and creature.
  const swallowerHealth = new Map<string, number>();
  // The effects an `endsEffect` Trigger is deleting (`<actor uuid>:<effect id>`).
  const ending = new Set<string>();
  const isActiveGM = () => game.users?.activeGM?.id === game.user.id;
  // The Triggers' failures the GM was told of this session: the same rule failing for the same reason is not told again.
  const toldFailures = new Set<string>();
  /** Tells the GM (this client runs every Trigger) that a Trigger's Action was refused or failed; ordinary play is not told. */
  const tellFailure = (rule: string, creature: AutomationActor | null) => (error: Data) => {
    const reason = refusalMessage(error, game as never);
    const key = `${rule}|${reason}`;
    if ( ordinaryFailure(error) || toldFailures.has(key) ) return void logger.warn(`Wild Path | ${rule} did not run`, error);
    toldFailures.add(key);
    gmNotice("WILDPATH.NOTICE.TriggerFailed", {rule, name: (creature as {name?: string} | null)?.name ?? "", reason}, error, {game, logger});
  };
  const legacyRules = () => (game as {settings?: {get(scope: string, key: string): unknown}}).settings?.get("wildpath", "rulesVersion") === "2014";

  /**
   * `tags` and `targets` are the event's (an `action.completed`'s Action: its tags, its targets), which a Trigger's
   * `match` (tagsAll, tagsAny, notTagsAny) reads. `key` names the event once and for all (the completed Action's
   * resolution id): each Trigger's run is keyed by it, so the same event never runs a Trigger twice. `initiatorUserId`:
   * the user whose Action it follows, who answers its Triggers' choices ("you can", a creature to pick). `ancestry`: a
   * reaction's, whose completion this event is (runAuthorityAction).
   */
  async function dispatch(type: string, {actor, token=null, data={}, owners=null, tags=[], targets=[], key=null,
    initiatorUserId=null, ancestry=null}: {actor: AutomationActor | null; token?: AutomationToken | null; data?: Data; owners?: Owner[] | null;
    tags?: string[]; targets?: Data[]; key?: string | null; initiatorUserId?: string | null; ancestry?: Data[] | null}) {
    if ( !actor || !isActiveGM() ) return [];
    if ( type === AUTOMATION_EVENT_TYPES.REST_COMPLETED ) await restEnded?.(actor, data.restType);
    // An event the GM raises itself (a turn, an initiative) is a creature's: its Triggers' choices go to its player.
    initiatorUserId ??= playerOf(game, actor);
    // Read once: another dispatch raises `sequence` while this one waits, and an id used twice is a run skipped.
    const dispatchId = ++sequence;
    const event = automationEvent({id: `${type}:${actor.uuid}:${dispatchId}`, type, actorId: actor.id,
      tokenId: token?.id ?? null, data, tags, targets});
    const self = {actorRef: actor.uuid, ...tokenSource(token)};
    const states = [];
    // The effects it had as this damage came: one a Trigger below gives for it repeats no save against that same damage. A turn's are
    // those before its lasting areas answered it (`data.hadEffects`, WildPathCombat): one an area just gave waits a turn.
    const hadEffects = Array.isArray(data.hadEffects) ? new Set(data.hadEffects) : (type === "damage.taken") ? new Set([...(actor.effects ?? [])].map(effect => effect.id)) : null;
    // Predicates see its size as it stands (`size`: "while Large or Medium"), its conditions too ("unless the azer has the Incapacitated condition"), and how far a possession's
    // Token stands from its body's (`form.distance`: WildPathActor#formDistance).
    const contextOf = () => ({...(token ? {size: foundryTokenCreatureSize(token as never) as string} : {}), ...sunlightContext(token as never), ...environmentContext(token as never), conditions: [...((actor as {statuses?: Iterable<string>}).statuses ?? [])],
      enemiesWithin: enemiesWithin(token as never), form: {distance: (actor as {formDistance?: number | null}).formDistance ?? null},
      // What it did this turn ("if you didn't attack on your turn"): the turn that ended, for its end.
      ...turnFacts(actor as never, {game: game as never, at: type.startsWith("turn.") ? data as never : null}),
      // Its first turn of this combat: a turn event tells its own round, as the combat has gone on from one that ended.
      firstTurn: type.startsWith("turn.") ? (data.round === beganIn(combatantOf(token as never, combatOf(token as never, game as never)))) : firstTurnOf(token as never, game as never)});
    // The effects an `endsEffect` Trigger ended here with nothing run yet: another of the same effect may still answer.
    const unanswered = new Set<string>();
    // Whether a trigger's predicate still holds on the creature as the Actions run so far left it.
    const stillHolds = (id: string) => automationTriggers(actor, event, contextOf(), owners, token as Placed | null).some(entry => entry.id === id);
    const eventSequence = key ?? dispatchId;
    // An Emanation on a turn event is a lasting aura, which gives no cover (Q37); one on another event (a death burst) is
    // an instant area, which keeps it from its creature (Q103 default), as do the swallowed and the held.
    const lastingAura = (around?: {radius?: unknown} | null) => Boolean(around?.radius) && TURN_EVENTS.includes(type);
    // The dead keep their place in the turn order (unless the GM skips the defeated): on its turn a body bleeds no more, nor
    // saves again. What heals it (a Troll's Regeneration) still runs.
    const bodyTurn = () => TURN_EVENTS.includes(type) && deadCreature(actor as never);
    for ( const {id, definition, label, policy, around, owner, runsFor, carryKey, every, at: hour, actsFor, endsEffect} of automationTriggers(actor, event, contextOf(), owners, token as Placed | null) ) {
      if ( ["others", "swallowed"].includes(String(around?.on)) ) continue;
      // A "you can" (Persistent Rage when initiative is rolled): Never skips it, Always uses it, Ask asks its controller.
      const optional = ((definition.configuration ?? []) as Data[]).some(choice => choice.id === "use");
      if ( optional && (policy === "never") ) continue;
      // Once per interval the time covered, counting on from what earlier time changes left over (its owner's
      // `flags.wildpath.elapsed`). An earlier interval's Actions may have changed the creature (healed it full): time counts
      // only while its predicate holds, and stands still, kept, while it does not.
      if ( (type === TIME_ELAPSED) && ((!(every > 0) && (hour === null)) || (states.length && !stillHolds(id))) ) continue;
      // One at an hour counts nothing on: it runs once for each time the clock passed it.
      const passed = ((type === TIME_ELAPSED) && (hour !== null)) ? hoursPassed(hour, Math.max(0, Number(data.seconds) || 0),
        Number(data.worldTime ?? worldTimeOf(game as never)), (game as {time?: {calendar?: {days?: object}}}).time?.calendar?.days as never) : null;
      if ( passed === 0 ) continue;
      const elapsed = (type === TIME_ELAPSED) ? (Number(owner.flags?.wildpath?.elapsed?.[carryKey]) || 0) + Math.max(0, Number(data.seconds) || 0) : 0;
      // One that ends its own effect (`endsEffect`: Oil's extra Fire, "and the oil is gone") does so as its event comes,
      // whoever its Action then reaches and whether it can be paid: "the next time" is over. It goes before its Action's
      // damage lands, so that damage cannot fire it again; a second event that listed it before then finds it ending or
      // gone and runs nothing. Not an Item's, nor one an ended effect's own dispatch (`owners`) runs, nor an interval's
      // before it is over.
      const ends = endsEffect && !owners && ![...(actor.items ?? [])].includes(owner) && ((type !== TIME_ELAPSED) || (passed !== null) || (elapsed >= every));
      if ( ends && !unanswered.has(owner.id) ) {
        if ( ending.has(`${actor.uuid}:${owner.id}`) || ![...(actor.effects ?? [])].includes(owner) ) continue;
        ending.add(`${actor.uuid}:${owner.id}`);
        try {
          await (actor as {deleteEmbeddedDocuments?(type: string, ids: string[]): Promise<unknown>}).deleteEmbeddedDocuments?.("ActiveEffect", [owner.id]);
        } finally {
          ending.delete(`${actor.uuid}:${owner.id}`);
        }
        unanswered.add(owner.id);
      }
      if ( bodyTurn() && (definition.damage as unknown[] | undefined)?.length ) continue;
      // One acting for a related creature (`actsFor`: "giver", the creature that grafted its own as that one dies) runs as
      // that creature, from its Token (creatureToken): its cost, range, Emanation and `self` are that creature's. None
      // living runs nothing.
      const runner = actsFor ? (relatedCreature as (creature: string, context: Data) => AutomationActor | null)(actsFor, {owner, actor}) : actor;
      if ( !runner || (actsFor && deadCreature(runner as never)) ) continue;
      const at = (actsFor ? creatureToken(runner as never) : token) as Placed | null;
      const own = actsFor ? {actorRef: runner.uuid, ...tokenSource(at)} : self;
      if ( !affordable(runner, definition, event) ) continue;
      // A creature its controller picks as it runs (`targetChoice: {from: "creatures", range, includeSelf}`: "a creature
      // you can see within 60 feet"): every creature in range (creaturesInRange). Or the first creature its event names
      // (`trigger-target`: the completed Action's target). Or one of those its `around` reaches (`from: "around"`: "one
      // enemy within 5 feet of it", "one creature Grappled by you"), each prepared the same way.
      const choice = definition.targetChoice as {from?: string; range?: number; includeSelf?: boolean} | undefined;
      const picksAround = (choice?.from === "around") && Boolean(around);
      const choosing = ((choice?.from === "creatures") && !around) || picksAround;
      const placed = (list: Placed[]) => placedTargets(list, at?.parent?.id);
      const sceneTokens = [...(at?.parent?.tokens ?? [])] as Array<Placed & {hidden?: boolean}>;
      const pickable = (other: Placed & {hidden?: boolean}) => (other.hidden !== true) && !deadCreature(other.actor);
      const eventTarget = String((targets[0] as {tokenId?: string} | undefined)?.tokenId ?? "");
      // Its Emanation's centre (`around.anchor`, docs/architecture/targeting.md "Anchors"): its own creature, or the
      // event's first target ("trigger-target": Ice Knife's shard bursting on the creature it was flung at, hit or miss),
      // that creature then in it too (not with `includeAnchor: false`). One whose anchor is gone from the scene runs nothing.
      const anchoring = (around?.anchor ?? "self") !== "self";
      const anchored = anchoring ? anchorToken(String(around?.anchor), at as Placed & {hidden?: boolean} | null, sceneTokens, eventTarget) : null;
      if ( anchoring && !anchored ) continue;
      // Everyone in the Emanation (or swallowed, or held by a condition) at once: one Action, one damage roll (2024).
      // Never a dead creature, an object now (a creature that died swallowed).
      const acted = around ? placed((around.swallowed ? swallowedBy(runner, at)
        : around.condition ? heldBy(runner, at, around)
          : anchored ? [...((around.includeAnchor === false) ? [] : [anchored]), ...tokensAround(anchored as never, around as never) as Placed[]]
            : [...((around.includeSelf && at) ? [at] : []), ...tokensAround(at as never, around as never) as Placed[]])
        .filter(other => actsOn(definition, at)(other)
          // "Other than you", standing beside the creature it is centred on.
          && !(anchored && (other.id === at?.id) && ((definition.targeting as Data | undefined)?.notSelf === true)) && (!picksAround || pickable(other))))
        : choosing ? [...(choice?.includeSelf ? [own] : []), ...placed(creaturesInRange(at, definition))]
          : (choice?.from === "trigger-target") ? placed([anchorToken("trigger-target", null, sceneTokens, eventTarget)]
            .filter((other): other is Placed => Boolean(other?.actor) && !barredTarget(definition, at, other!)))
            : [own];
      // Nobody in its Emanation: what it does to its own creature and Item still happens (a Helm of Brilliance's d20 and its end).
      const alone = (around && !picksAround && !acted.length) ? onItself(definition) : null;
      if ( !acted.length && !alone ) continue;
      if ( ends ) unanswered.delete(owner.id);
      let runs = 1;
      // An interval's rest is written before any run, so a failed or repeated run never runs twice. One whose effect it just
      // ended runs once, with nothing left to write on.
      if ( (passed !== null) && !ends ) runs = Math.min(passed, MAX_INTERVAL_RUNS);
      else if ( (type === TIME_ELAPSED) && !ends ) {
        runs = Math.min(Math.floor(elapsed / every), MAX_INTERVAL_RUNS);
        await owner.update?.({[`flags.wildpath.elapsed.${carryKey}`]: elapsed % every});
      }
      for ( let run = 0; run < runs; run++ ) {
        // Each further run only while its predicate still holds on the creature as the last one left it.
        if ( run && !stillHolds(id) ) break;
        const state = await runAuthorityAction({coordinator, resolveAction, logger, senderUserId: game.user.id,
          resolutionId: run ? `${id}:${eventSequence}:${run}` : `${id}:${eventSequence}`, definition: alone ?? definition, label, actorRef: runner.uuid,
          source: tokenSource(at), targets: alone ? [own] : acted as Data[],
          // One creature it picks (the Faithful Hound's bite) is a targeted attack, not an aura's save: it keeps cover.
          sourceEvent: event, initiatorUserId: actsFor ? playerOf(game, runner) : initiatorUserId, noCover: lastingAura(around) && !picksAround, item: runsFor, ancestry,
          // An anchored burst's cover is judged from its centre, not from the creature whose Trigger it is.
          ...(anchored ? {coverFrom: anchored.id} : {}), onFailure: tellFailure(label, runner),
          ...((optional && (policy === "always")) ? {configuration: {choices: {use: "use"}}} : {})});
        if ( state ) states.push(state);
      }
    }
    // Others' auras around it (a Pit Fiend's Fear Aura: "any enemy that starts its turn in the aura").
    const placed = token as Placed | null;
    for ( const bearer of (TURN_EVENTS.includes(type) && placed?.parent?.tokens) ? [...placed.parent.tokens] : [] ) {
      if ( (bearer.id === placed?.id) || !bearer.actor ) continue;
      // Swallowed by it: its Hit Points as this turn starts, and its regurgitating save as it ends (regurgitate).
      if ( fromSource(actor, bearer.actor).coverTotal ) {
        const key = `${bearer.actor.uuid}:${actor.uuid}`;
        const health = Number((bearer.actor as {system?: {resources?: {health?: {value?: number}}}}).system?.resources?.health?.value) || 0;
        if ( type === "turn.started" ) swallowerHealth.set(key, health);
        else if ( swallowerHealth.has(key) ) {
          const lost = (swallowerHealth.get(key) ?? 0) - health;
          swallowerHealth.delete(key);
          states.push(...await regurgitate(bearer, lost, `${dispatchId}:${bearer.id}:${placed?.id}`));
        }
      }
      for ( const run of othersAnswers(bearer, event, actor, placed!, self, eventSequence) ) {
        const state = await run();
        if ( state ) states.push(state);
      }
    }
    // Not a turn: whoever stands near answers apart, never awaited, as the Action that killed or healed it is still going on
    // and a bearer's own answer may wait on a prompt. Who answers is settled now, while its Token stands.
    if ( !TURN_EVENTS.includes(type) && OTHERS_EVENTS.includes(type) && placed?.parent?.tokens ) {
      const answers = [...placed.parent.tokens].filter(bearer => (bearer.id !== placed.id) && bearer.actor && !deadCreature(bearer.actor) && answersEvent(bearer.actor, type))
        .flatMap(bearer => othersAnswers(bearer, event, actor, placed, self, eventSequence));
      void (async () => { for ( const run of answers ) await run(); })().catch(error => logger.warn(`Wild Path | An answer to ${type} failed`, error));
    }
    // A table its effect draws as its turn starts (2024 Confusion's behavior), posted as its creature's.
    if ( (type === "turn.started") && !bodyTurn() ) await drawTurnTables(actor, token);
    // Suffocating, out of breath: a level of Exhaustion as its turn ends, or 0 Hit Points in 2014.
    if ( type === "turn.ended" ) await suffocate(actor as SuffocatingActor, token, legacyRules() ? dropToZero : null);
    // Repeated saves: the creature rolls each again as its own Action; a success ends what that save let in.
    for ( const group of bodyTurn() ? [] : repeatSaveGroups([...((actor.effects ?? []) as Iterable<RepeatSaveEffect>)].filter(effect => !hadEffects || hadEffects.has(effect.id)),
      type, data.resolutionId, effect => {
        const giver = (effectGiverActor as (effect: unknown) => {uuid?: string} | null)(effect);
        return {sourceOutOfSight: effectSourceOutOfSight(token as never, effect as never), giverDistance: giver ? distanceFrom(token)(giver) : undefined,
          damagedByGiver: Boolean(data.damagerRef) && (giver?.uuid === data.damagerRef)};
      },
      (type === SAVE_NOW) ? data.effectIds as string[] : null) ) {
      const rollOnSelf = async (kind: string, itsDefinition: Data) => {
        const state = await runAuthorityAction({coordinator, resolveAction, logger, senderUserId: game.user.id,
          resolutionId: `${kind}:${actor.id}:${dispatchId}:${group.key}`, definition: itsDefinition, label: group.name, actorRef: actor.uuid,
          source: tokenSource(token), target: self}) as {status?: string; results?: {saveResolution?: {successes?: unknown[]; failures?: unknown[]}}} | null;
        if ( state ) states.push(state);
        return state;
      };
      const state = await rollOnSelf("repeat-save", repeatSaveDefinition(group));
      const damage = ((state?.status === "completed") && state.results?.saveResolution?.failures?.length) ? repeatDamageDefinition(group) : null;
      if ( damage ) await rollOnSelf("repeat-damage", damage);
      // Its tally: a success, or a failure that resolved, counts; at its count the group's effects end, its last failure
      // first giving what it gives (`failed`).
      const saved = Boolean(state?.results?.saveResolution?.successes?.length);
      const lost = !saved && (state?.status === "completed") && Boolean(state.results?.saveResolution?.failures?.length);
      if ( !saved && !lost ) continue;
      // One its save never ends (`persists`: Bestow Curse's "at the start of each of its turns"): each failure gives its `failed`.
      const {tally, ends} = group.persists ? {tally: null, ends: lost} : tallyRepeatSave(group, saved);
      const held = actor as {effects?: {get?(id: string): unknown}; deleteEmbeddedDocuments?(type: string, ids: string[], options?: object): Promise<unknown>;
        updateEmbeddedDocuments?(type: string, updates: Data[]): Promise<unknown>};
      const stored = (effectId: string) => JSON.stringify((held.effects?.get?.(effectId) as RepeatSaveEffect | undefined)?.flags?.wildpath?.conditionEffect ?? null);
      let present = group.effectIds.filter(effectId => held.effects?.get?.(effectId));
      const before = new Map(present.map(effectId => [effectId, stored(effectId)]));
      const failed = (ends && lost) ? repeatFailedDefinition(group) : null;
      if ( failed ) {
        const given = await rollOnSelf("repeat-failed", failed);
        // What its last failure gives did not land (refused, failed): the effects and their tally stay, so its next save
        // tries again rather than the creature going free.
        if ( (given?.status !== "completed") || group.persists ) continue;
        // One of its own effects given again in place (the same slug) is what the failure gives now: it stays, its tally
        // over, and its save too (a refresh merges its flags) unless a row it gives repeats one.
        const again = present.filter(effectId => ![before.get(effectId), "null"].includes(stored(effectId)));
        present = present.filter(effectId => stored(effectId) === before.get(effectId));
        const repeats = (group.failed as Array<{repeatSave?: unknown}>).some(row => row.repeatSave);
        if ( again.length ) await held.updateEmbeddedDocuments?.("ActiveEffect", again.map(_id => ({_id, "flags.wildpath.repeatTally": null,
          ...(repeats ? {} : {"flags.wildpath.conditionEffect.metadata.repeatSave": null})})));
      }
      if ( group.persists ) continue;
      if ( ends && lost && !failed ) {
        // Its last failure gives nothing new: its effects stay for the rest of their duration, saved against no more
        // (2024 Contagion: "If the target fails three of the saves, the spell lasts for 7 days on it").
        if ( present.length ) await held.updateEmbeddedDocuments?.("ActiveEffect", present.map(_id => ({_id, "flags.wildpath.repeatTally": null,
          "flags.wildpath.conditionEffect.metadata.repeatSave": null})));
      } else if ( ends ) {
        // A success is told as its cause (a Harpy's song: "Success: The target is immune ... for 24 hours").
        if ( present.length ) await held.deleteEmbeddedDocuments?.("ActiveEffect", present, saved ? {wildpath: {endedBy: "repeatSave"}} : {});
      } else if ( present.length && ((group.successes ?? 1) > 1 || (group.failures != null)) ) {
        await held.updateEmbeddedDocuments?.("ActiveEffect", present.map(_id => ({_id, "flags.wildpath.repeatTally": tally})));
      }
    }
    return states;
  }

  /**
   * What `bearer`'s `around.on: "others"` Triggers do at this event of another creature (`actor`, its Token `placed`, its ref
   * `self`): a run for each that answers, which does nothing when it can't be paid by then.
   */
  function othersAnswers(bearer: Placed, event: Data, actor: AutomationActor, placed: Placed, self: Data, sequence: string | number) {
    const own = bearer.actor!;
    const type = String(event.type);
    const turn = TURN_EVENTS.includes(type);
    // It lies dead, or a monster that dropped does: that is what is answered.
    const dead = [CREATURE_DIED, CREATURE_DOWNED].includes(type);
    const theirs = {...sunlightContext(bearer as never), ...environmentContext(bearer as never), conditions: [...(own.statuses ?? [])],
      ...turnFacts(own as never, {game: game as never, at: turn ? event.data as never : null})};
    return automationTriggers(own, event, theirs, null, bearer).flatMap(({id, definition, label, policy, around, runsFor}) => {
      // Its "can" (Stony Lethargy: "the spirit can target it") as its own triggers' "you can": Never, Always or Ask.
      const optional = ((definition.configuration ?? []) as Data[]).some(choice => choice.id === "use");
      // Within its Emanation, bound to it by its condition (`condition`, `from`), or both when it says both.
      if ( (around?.on !== "others") || (optional && (policy === "never")) ) return [];
      const reached = () => actsOn(definition, bearer, dead)(placed)
        && (Boolean(around.condition && !around.radius) || tokensAround(bearer as never, {...around, dead} as never).some(other => other.id === placed.id))
        && (!around.condition || heldBy(own, bearer, around).some(other => other.actor === actor));
      // On a turn it is asked as its run comes, after those before it; any other event finds who stood there as it happened.
      if ( !turn && !reached() ) return [];
      const at = {tokenId: bearer.id, sceneId: placed.parent?.id};
      // One that targets itself ("when a creature near it dies, it regains 5 Hit Points") acts on its own creature; on a turn,
      // as ever, on the creature whose turn it is.
      const onItself = !turn && ((definition.targeting as Data | undefined)?.type === "self");
      return [async () => {
        // An answer before it may have spent what this one costs, and its creature may have died since.
        if ( (turn ? !reached() : deadCreature(own)) || !affordable(own, definition, event) ) return null;
        return runAuthorityAction({coordinator, resolveAction, logger, senderUserId: game.user.id,
          resolutionId: `${id}:${sequence}:${bearer.id}:${placed.id}`, definition, label, actorRef: own.uuid,
          source: at, target: onItself ? {actorRef: own.uuid, ...at} : self, initiatorUserId: playerOf(game, own),
          noCover: turn && Boolean(around.radius), item: runsFor, onFailure: tellFailure(label, own),
          ...((optional && (policy === "always")) ? {configuration: {choices: {use: "use"}}} : {})});
      }];
    });
  }

  /**
   * A round of `creatures`' combat began or is over (Combat): `round.started` or `round.ended` on each living one that answers
   * it, in turn order. The active GM only; Combat raises each round's once.
   */
  async function onRound(type: string, round: number, creatures: Iterable<{actor?: AutomationActor | null; token?: AutomationToken | null}>) {
    const states: unknown[] = [];
    const told = new Set<AutomationActor>();
    for ( const {actor, token} of creatures ) {
      if ( !actor || told.has(actor) || deadCreature(actor as never) || !answersEvent(actor, type) ) continue;
      told.add(actor);
      states.push(...await dispatch(type, {actor, token: token ?? null, data: {round}}));
    }
    return states;
  }

  /**
   * A swallower that lost `lost` Hit Points on a swallowed creature's turn (2024 Purple Worm: "takes 30 damage or more on
   * a single turn from a creature inside it"): at its threshold it saves (its `on: "swallowed"` Trigger's Action), and
   * on a failure every creature it swallowed comes out beside it, Prone, without what the swallow gave it.
   */
  async function regurgitate(bearer: Placed, lost: number, key: string) {
    const states: unknown[] = [];
    for ( const {id, definition, label, around, runsFor} of automationTriggers(bearer.actor as AutomationActor, {type: "turn.ended"}, {}) ) {
      if ( (around?.on !== "swallowed") || !(lost >= (Number(around.threshold) || Infinity)) ) continue;
      const self = {actorRef: bearer.actor?.uuid, tokenId: bearer.id, sceneId: bearer.parent?.id};
      const state = await runAuthorityAction({coordinator, resolveAction, logger, senderUserId: game.user.id,
        resolutionId: `${id}:${key}`, definition, label, actorRef: String(bearer.actor?.uuid), source: {tokenId: bearer.id,
          sceneId: bearer.parent?.id}, target: self, item: runsFor, onFailure: tellFailure(label, bearer.actor ?? null)}) as {results?: {saveResolution?: {successes?: unknown[]}}} | null;
      if ( state ) states.push(state);
      // Only a save it failed lets them out (not a save that never resolved).
      if ( !(state as {results?: {saveResolution?: {failures?: unknown[]}}} | null)?.results?.saveResolution?.failures?.length ) continue;
      const held = swallowedBy(bearer.actor as AutomationActor, bearer);
      const size = Number((bearer.parent as {grid?: {size?: number}} | null)?.grid?.size) || 100;
      const at = bearer as Placed & {x?: number; y?: number; width?: number};
      for ( const [index, other] of held.entries() ) {
        const actor = other.actor as (AutomationActor & {deleteEmbeddedDocuments?(type: string, ids: string[]): Promise<unknown>;
          toggleCondition?(id: string): Promise<unknown>; statuses?: Set<string>}) | null;
        const ids = (effectsFrom as (holder: unknown, source: unknown) => {id: string}[])(actor, bearer.actor).map(effect => effect.id);
        if ( ids.length ) await actor?.deleteEmbeddedDocuments?.("ActiveEffect", ids);
        if ( !actor?.statuses?.has?.("prone") ) await actor?.toggleCondition?.("prone");
        // "falls in a space within 5 feet": the next free spaces down its right side.
        await (other as {move?(waypoints: Data[]): Promise<unknown>}).move?.([{x: (at.x ?? 0) + ((Number(at.width) || 1) * size),
          y: (at.y ?? 0) + (index * size), action: "displace"}]);
      }
    }
    return states;
  }

  /**
   * The Actions a completed Action's drawn options use (`useAction`, read by usedOptionActions): each of its creature's
   * Action Items so named runs as part of that use, paying nothing, at the creatures that drew it (itself when it had
   * none, or when the used Action targets only itself), on behalf of `initiatorUserId`; keyed by `key` (the completed
   * resolution), so it never runs twice; `holdsActor` when that Action was its creature's own (a user's), so its creature's
   * next Action waits for them (Q27), never for one a Trigger or an area ran. One its creature lacks, whose creatures are no longer on the scene, or that
   * covers an area (placed by its user) is the GM's to use by hand, but for an instant Emanation from its user, which acts
   * on those within it as a click's area would be. Active GM only.
   * A use may also give `castLevel` (a spell cast free at that level: atCastLevel) and `confirm` (its user is first asked
   * Release or Not now: releaseChoice), and `notice`, the GM notice when it cannot run (UsedActionFailed by default).
   * Each runs as its Item (`item`: its id, rules, `grantedBy` and `source`), so its own Modifiers count and a spell's level
   * is recorded for its follow-ups as for a cast; and as its creature's own use (`ownUse`, unless the caller says not:
   * a stored cast's release), so Forbid, its gear, ammunition and Charmed are checked as for a click; and with its own
   * targeting's limits (`limits`: a Grapple's size, `notSelf`) whoever started it.
   * An entry with `use` (usedDefinitionActions: a definition's `uses`, after the drawn ones) names its Action by definition
   * id, Item id or `common:<id>` (a common action: commonAction) and runs it as usedDefinition gives it (its economy free,
   * a limited pool's charge paid), keyed `<key>:use:<index>:<id>`, answering the completed Action's `event` (`sourceEvent`):
   * "same" at the creatures that Action completed on other than its own creature (never on it unless the used Action
   * targets only itself or none); "pick" at one creature its user picks in range (creaturesInRange, chosenTarget; "other", none of `targets`), one its
   * limits bar left out of the pick (foundryActionIntentToStagedOptions). One with nobody to act on,
   * and one its own use refuses (Forbid, its gear, ammunition, Charmed), is told to the GM and, for its creature's own use,
   * to its user (`coordinator.tellUser`).
   */
  async function useActions({actor, token=null, uses=[], key, initiatorUserId=null, holdsActor=false, ownUse=true, event=null, ancestry=null, knockOut=false}: {
    actor: AutomationActor | null; token?: AutomationToken | null; uses?: Array<{actionId: string; label?: string | null;
      targets: Array<{tokenId?: string | null}>; castLevel?: number | null; confirm?: boolean; notice?: string; use?: Data | null;
      index?: number}>;
    key: string; initiatorUserId?: string | null; holdsActor?: boolean; ownUse?: boolean;
    event?: {tags?: string[]; targets?: Data[]} | null; ancestry?: Data[] | null; knockOut?: boolean}) {
    if ( !actor || !isActiveGM() ) return [];
    const items = [...(actor.items ?? [])];
    const sceneTokens = [...((token as Placed | null)?.parent?.tokens ?? [])];
    const self = {actorRef: actor.uuid, ...tokenSource(token)};
    const name = (actor as {name?: string}).name ?? actor.id;
    const i18n = (game as {i18n?: {localize?(key: string): string}}).i18n;
    // The completed Action a definition's use answers: what its pick (chosenTarget) needs.
    const sourceEvent = automationEvent({id: key, type: "action.completed", actorId: actor.id, tokenId: token?.id ?? null,
      tags: event?.tags ?? [], targets: event?.targets ?? []});
    const tell = async (notice: string, data: Data, resolutionId: string) => {
      const text = gmNotice(notice, data, undefined, {game, logger});
      if ( ownUse ) await coordinator.tellUser?.({userId: initiatorUserId, resolutionId, reason: text});
    };
    const states = [];
    for ( const {actionId, label=null, targets, castLevel=null, confirm=false, use=null, index=0,
      notice=(use ? "WILDPATH.NOTICE.UseFailed" : "WILDPATH.NOTICE.UsedActionFailed")} of uses ) {
      const localize = (text: string) => i18n?.localize?.(text) ?? text;
      const listed = actionId.startsWith("common:") ? commonAction(actor, actionId.slice("common:".length), {localize,
        legacyRules: legacyRules()}) as
        {name?: string; system: {definition: Data}} | null : null;
      // An attack used as part of another (Glorious Defense's after a miss) is not an Opportunity Attack: neither tagged one
      // (Sentinel's Halt answers those) nor named one, but its weapon, as the reaction provider's Retaliation drops it.
      const prefix = `${localize("WILDPATH.COMMON.OpportunityAttack")} (`;
      const weaponName = String(listed?.name ?? "").startsWith(prefix) ? String(listed?.name).slice(prefix.length, -1)
        : localize("WILDPATH.COMMON.UnarmedStrike");
      const common = (listed && (actionId === "common:opportunity")) ? {name: weaponName, system: {definition: {...listed.system.definition,
        label: weaponName, tags: ((listed.system.definition.tags ?? []) as string[]).filter(tag => tag !== "opportunity")}}} : listed;
      const item = common ? null : actionItemOf(items, actionId);
      // At its own costs, as a reaction's answer: never the turn's Readied or extra Light attack (withAttackOpenings).
      const written = common?.system.definition ?? (item ? definitionFor(item, {readied: false}).definition : null);
      const own = (written && use) ? usedDefinition(written, use) as Data : written;
      const used = String((item && shownName(item)) ?? common?.name ?? label ?? actionId);
      const resolutionId = use ? `${key}:use:${index}:${actionId}` : `${key}:use:${actionId}`;
      const targeting = String((own?.targeting as {type?: string} | undefined)?.type ?? "");
      const onSelf = ["self", "none"].includes(targeting);
      // An instant Emanation from its user (a burst "from you") is measured as a click's is (foundryAreaFootprint, then
      // foundryAreaTargetTokens: its heights, its user outside it), whoever drew it; it keeps cover (Q103 default).
      // shortcut: a lasting one (`area.persistence`) is still the GM's, as its area is not placed; upgrade by placing it
      // through the areas adapter. shortcut: its size is the written one, as its choices (a scaleArea level) are made
      // after its targets; upgrade by resolving its configuration first.
      const area = own?.area as {shape?: string; size?: {value?: unknown}; persistence?: unknown} | undefined;
      const emanation = (targeting === "area") && runsUnaimed(own) && Boolean(token?.parent) && (Number(area?.size?.value) > 0);
      // Not measured (no grid, no footprint) is the GM's, as an area always was.
      const measured = emanation ? foundryAreaFootprint({definition: own as never, sourceToken: token as never, points: []}) : null;
      const ids = targets.map(target => target.tokenId);
      const placed = onSelf ? [] : measured?.ok
        ? placedTargets((foundryAreaTargetTokens({sourceToken: token as never, footprint: measured.footprint, definition: own as never}) as unknown as Placed[])
          .filter(actsOn(own ?? {}, token as Placed | null)), token?.parent?.id)
        : ["pick", "other"].includes(String(use?.target)) ? placedTargets(creaturesInRange(token as Placed | null, own ?? {})
          .filter(other => (use?.target === "pick") || !ids.includes(other.id)), token?.parent?.id)
          : placedTargets(sceneTokens.filter(other => ids.includes(other.id) && other.actor && !(use && (other.id === token?.id))), token?.parent?.id);
      // A measured Emanation with nobody in it does nothing, so there is nothing to tell.
      if ( measured?.ok && !placed.length ) continue;
      // A drawn ray with no creature drew it at its own (usedOptionActions); a definition's use needs one to act on.
      if ( !own || ((targeting === "area") && !measured?.ok) || (!onSelf && (use ? !placed.length : (ids.length && !placed.length))) ) {
        await tell(notice, {name, action: used}, resolutionId);
        continue;
      }
      const {controllerCosts: _paid, ...rest} = own;
      // Its Emanation already measured who it reaches; its "self" range would refuse them, as it does not for a click's area.
      if ( measured?.ok ) delete rest.range;
      const definition: Data = Number.isInteger(castLevel) ? atCastLevel(rest as {configuration?: Data[]}, Number(castLevel)) : rest;
      const configuration = [...(confirm ? [releaseChoice(String(label ?? used), String((item && shownName(item)) ?? actionId), castLevel)] : []),
        ...((definition.configuration ?? []) as Data[])];
      // Why its own use refused it (Forbid, its gear unequipped), told rather than only logged.
      let refusal = null as string | null;
      const state = await runAuthorityAction({coordinator, logger, senderUserId: game.user.id,
        resolveAction: async options => {
          const resolved = await resolveAction(options);
          if ( !resolved.ok ) refusal = String(resolved.reason ?? "");
          // Told below with its user, so runAuthorityAction does not tell its GM a second time (noTargets).
          const {noTargets: _told, ...rest} = resolved;
          return rest;
        },
        resolutionId, definition: {...definition, ...(use ? {} : {costs: {allOf: []}}), ...(confirm ? {configuration} : {})},
        label: used, actorRef: actor.uuid, source: tokenSource(token),
        ...(placed.length ? {targets: placed as Data[]} : {target: self}), ...(use ? {sourceEvent} : {}), initiatorUserId, holdsActor,
        item: item ?? null, ownUse, limits: true, ancestry, knockOut});
      if ( state ) states.push(state);
      else if ( refusal !== null ) await tell("WILDPATH.NOTICE.UseRefused", {name, action: used, reason: refusal}, resolutionId);
    }
    return states;
  }

  /**
   * `pool.changed` on `actor` (the active GM only) for each pool the resource mutation plans it has committed changed or
   * overfilled (poolChanges), its data `{resourceId, from, to, past}`: `to` the pool's value now, `from` that less the
   * plans' own change (the plans as committed; the value read live in case a later write landed), `past` what restores lost to its maximum.
   * One a test offer spent also tells `test` (the d20 test it changed) and `rolled` (what its own dice came to, null without any).
   * Keyed `<key>:pool:<actor uuid>:<pool id>`, so a repeated raise of one commit runs no Trigger twice. Raised by its
   * committers on the authority (a completed Action and a reaction child, a counter that wastes, a test offer's or a
   * Heroic Inspiration's card, a drop-to-0 rule, a healing bonus's pool), never for a sheet edit, a rest or a rollback.
   */
  async function raisePoolChanges({actor, token=null, plans=[], key, initiatorUserId=null}: {actor: AutomationActor | null;
    token?: AutomationToken | null; plans?: unknown[]; key: string; initiatorUserId?: string | null}) {
    if ( !actor || !isActiveGM() ) return [];
    const changes = new Map<string, {change: number; past: number; offer?: {test: string; rolled: number | null}}>();
    for ( const plan of plans ) for ( const {resourceId, change, past} of poolChanges(plan) as Array<{resourceId: string; change: number; past: number}> ) {
      const entry = changes.get(resourceId) ?? {change: 0, past: 0};
      const offer = (plan as {offer?: {test: string; rolled: number | null}}).offer ?? entry.offer;
      changes.set(resourceId, {change: entry.change + change, past: entry.past + past, ...(offer ? {offer} : {})});
    }
    const pools = (actor as {system?: {pools?: Array<{id?: string; value?: number}>}}).system?.pools ?? [];
    const states = [];
    for ( const [resourceId, {change, past, offer}] of changes ) {
      const pool = pools.find(entry => entry.id === resourceId);
      if ( !pool || (!change && !past) ) continue;
      const to = Number(pool.value) || 0;
      states.push(...await dispatch(POOL_CHANGED, {actor, token: token ?? creatureToken(actor as never) as AutomationToken | null, initiatorUserId,
        data: {resourceId, from: to - change, to, past, ...(offer ? {test: offer.test, rolled: offer.rolled} : {})}, key: `${key}:pool:${actor.uuid}:${resourceId}`}));
    }
    return states;
  }

  /**
   * From any client: the active GM dispatches at once, another client reports the event to it. With no GM to hear it, the
   * user is told which of the creature's automatic Actions did not run; nothing is said when it has none for the event.
   */
  async function report(type: string, {actor, data={}}: {actor: AutomationActor; data?: Data}) {
    const token = creatureToken(actor as never) as AutomationToken | null;
    if ( isActiveGM() ) return dispatch(type, {actor, token, data});
    const activeGM = game.users?.activeGM;
    try {
      if ( activeGM?.query ) {
        await activeGM.query(AUTOMATION_QUERY, {type, actorUuid: actor.uuid, data}, {timeout: 15000});
        return [];
      }
    } catch (error) {
      logger.warn(`Wild Path | The GM could not be told about ${type}`, error);
    }
    const event = automationEvent({id: `${type}:${actor.uuid}:unheard`, type, actorId: actor.id, tokenId: token?.id ?? null, data});
    const names = automationTriggers(actor, event, {conditions: [...((actor as {statuses?: Iterable<string>}).statuses ?? [])]}, null, token as Placed | null)
      .map(entry => String(entry.label ?? "")).filter(Boolean);
    const {ui} = globalThis as unknown as {ui?: {notifications?: {warn(text: string): void}}};
    const {i18n} = game as {i18n?: {format?(key: string, data: Data): string}};
    if ( names.length ) ui?.notifications?.warn(noticeText(i18n?.format?.("WILDPATH.NOTIFY.AutomationNoGM",
      {name: String((actor as {name?: string}).name ?? ""), actions: [...new Set(names)].join(", ")}) ?? names.join(", ")));
    return [];
  }

  /** The GM's query handler: a reportable event, on an Actor the server-attested sender owns. */
  async function handleQuery(payload: Data = {}, {user=null}: {user?: unknown} = {}) {
    const sanitize = REPORTED_EVENTS[String(payload.type)];
    if ( !sanitize || !user || (typeof payload.actorUuid !== "string") ) return {ok: false};
    const actor = await fromUuid?.(payload.actorUuid) as AutomationActor | null;
    if ( !actor?.testUserPermission?.(user, "OWNER") ) return {ok: false};
    // Answer at once: the Actions may wait on prompts far longer than a query lives.
    void dispatch(String(payload.type), {actor, token: creatureToken(actor as never) as AutomationToken | null, data: sanitize((payload.data ?? {}) as Data)})
      .catch(error => logger.warn(`Wild Path | ${String(payload.type)} automation failed`, error));
    return {ok: true};
  }

  // Effects whose release is running, by uuid: a second press runs nothing until it has resolved.
  const releasing = new Set<string>();

  /**
   * The GM's Release of an effect's stored cast (`storedCast`: Contingency): the effect's giver casts the stored spell
   * (useActions) on the effect's creature, free at the stored level, after its user (the giver's player, else the GM)
   * picks Release or Not now. Once it has resolved, the effect ends (an ending: its `effect.ended` Triggers run); Not now,
   * a failure, a cancel or a missing spell keep it. From another GM's client it asks the active GM, as report does.
   */
  async function releaseStored(effect: Owner & {uuid: string; parent?: unknown}) {
    if ( !isActiveGM() ) {
      try {
        await game.users?.activeGM?.query?.(RELEASE_QUERY, {effectUuid: effect.uuid}, {timeout: 15000});
      } catch (error) {
        logger.warn("Wild Path | The GM could not release the stored cast", error);
      }
      return [];
    }
    const stored = storedCastOf(effect);
    const holder = effect.parent as (PlacedActor & {documentName?: string; effects?: {get?(id: string): unknown};
      deleteEmbeddedDocuments?(type: string, ids: string[]): Promise<unknown>}) | null;
    // Nor one a Suppress rule of its creature silences (sourceSuppressed: a Contingency inside an Antimagic Field waits
    // until its creature leaves it; the release passes Forbid, and Unaffected spares a creature's own Actions on itself).
    if ( !stored || effect.disabled || (holder?.documentName !== "Actor") || releasing.has(effect.uuid)
      || sourceSuppressed(effect, holder) ) return [];
    releasing.add(effect.uuid);
    try {
      // The spell is its giver's (action-definitions.md "A stored cast"), cast at the creature holding it: itself for Contingency.
      const caster = ((effectGiverActor as (effect: unknown) => PlacedActor | null)(effect)) ?? holder;
      const own = caster.uuid === holder.uuid;
      const at = own ? null : creatureToken(holder) as AutomationToken | null;
      const id = (globalThis as {foundry?: {utils?: {randomID?(): string}}}).foundry?.utils?.randomID?.() ?? String(++sequence);
      // shortcut: it is always aimed at the holder (an area spell is refused), never at targets its user picks (a Ring of
      // Spell Storing's wearer); upgrade by leaving the targets to the user, as an ordinary use does, when one needs it.
      const [state] = await useActions({actor: caster, token: creatureToken(caster), key: `${effect.uuid}:release:${id}`,
        uses: [{actionId: stored.action, label: effect.name ?? null, targets: own ? [] : [{tokenId: at?.id ?? null}],
          castLevel: stored.level, confirm: true, notice: "WILDPATH.NOTICE.ReleaseFailed"}], initiatorUserId: playerOf(game, caster),
        // It was cast already: Forbid, gear and Charmed are not asked again (action-definitions.md "A stored cast").
        ownUse: false}) as
        Array<{status?: string; configuration?: unknown} | undefined>;
      if ( (state?.status !== "completed") || configurationDeclined(state.configuration) ) return [];
      if ( holder.effects?.get?.(effect.id) ) await holder.deleteEmbeddedDocuments?.("ActiveEffect", [effect.id]);
      return [state];
    } finally {
      releasing.delete(effect.uuid);
    }
  }

  /**
   * The active GM's query handler for a release: only a GM (the server-attested `user.isGM`, Assistant GMs included,
   * Q92 (f) default) may release. It answers at once: the release waits on its user's pick far longer than a query lives.
   */
  async function handleRelease(payload: Data = {}, {user=null}: {user?: {isGM?: boolean} | null} = {}) {
    if ( !user?.isGM || !isActiveGM() || (typeof payload.effectUuid !== "string") ) return {ok: false};
    const effect = await fromUuid?.(payload.effectUuid) as (Owner & {uuid: string}) | null;
    if ( !effect ) return {ok: false};
    void releaseStored(effect).catch(error => logger.warn("Wild Path | The stored cast could not be released", error));
    return {ok: true};
  }

  /** Each table its creature's enabled effects draw as its turn starts (`drawsAtTurnStart`), to chat as its creature's. */
  async function drawTurnTables(actor: AutomationActor, token: AutomationToken | null) {
    const {i18n} = game as {i18n?: {localize?(key: string): string}};
    const drawn = [];
    for ( const effect of [...(actor.effects ?? [])] as Array<{disabled?: boolean; flags?: {wildpath?: {conditionEffect?: {definition?: Data}}}}> ) {
      const uuid = effect.flags?.wildpath?.conditionEffect?.definition?.drawsAtTurnStart;
      if ( effect.disabled || !uuid || sourceSuppressed(effect, actor) ) continue;
      const table = await fromUuid?.(String(uuid)) as {draw?(options: Data): Promise<{results?: unknown[]; roll?: unknown}>;
        toMessage?(results: unknown[], options: Data): Promise<unknown>} | null;
      const result = await table?.draw?.({displayChat: false});
      if ( !result?.results?.length ) continue;
      // Its turn's Token speaks (an Actor alone would get a linked Token on the GM's canvas), unnamed while hidden.
      const speaker = hiddenSpeaker(token, i18n?.localize?.("WILDPATH.REACTIONS.Event.Someone") ?? "")
        ?? (globalThis as {ChatMessage?: {getSpeaker?(data: Data): unknown}}).ChatMessage?.getSpeaker?.({actor, token});
      await table?.toMessage?.(result.results, {roll: result.roll, messageData: {speaker}});
      drawn.push(result);
    }
    return drawn;
  }

  /**
   * An effect that ended (deleted, but not as a rollback or a replacement: `{wildpath: {ended: false}}`): its own
   * `effect.ended` Triggers run as authority Actions on its creature (Haste's lethargy). An Item's enchantment
   * (`flags.wildpath.enchantment.creatorRef`) runs them on its creator, never on whoever holds the Item (a soul
   * vessel broken returns its caster), and only from an Item a creature holds whose copy (same key, creator and making)
   * lives on no creature: a world or compendium copy, or a duplicate going, ends nothing. Only the active GM dispatches.
   * The ending that ended it (`{wildpath: {endedBy}}`: an endsWhen value, the runtime's endEffects, or `repeatSave`, its repeated save's success) reaches the Trigger as
   * `event.data.endedBy` from whichever client deleted it: an ending a player's client commits (a potion's `healed`)
   * keeps its cause, and only an owner of the effect, who could delete it anyway, can delete it with one.
   * A deletion this client made inside a transaction (`{wildpath: {endsAfterCommit: true}}`, by `userId`) waits: the
   * transaction runs it once it has committed (endEffectsAfterCommit), and never once it has rolled back.
   */
  async function onEffectDeleted(effect: Owner & {parent?: unknown; flags?: {wildpath?: {enchantment?: {key?: string; creatorRef?: string; at?: number}}}},
    options: {wildpath?: {ended?: boolean; endedBy?: unknown; endsAfterCommit?: boolean}} = {}, userId: string | null = null) {
    if ( options?.wildpath?.endsAfterCommit && (userId === game.user.id) ) return [];
    const parent = effect?.parent as {documentName?: string; parent?: {documentName?: string}} | null;
    const enchantment = effect.flags?.wildpath?.enchantment;
    const creatorRef = ((parent?.documentName === "Item") && (parent.parent?.documentName === "Actor")) ? enchantment?.creatorRef : null;
    if ( !isActiveGM() || (options?.wildpath?.ended === false) || ((parent?.documentName !== "Actor") && !creatorRef)
      || !(effect.system?.ruleElements ?? []).some(rule => (rule.type === "Trigger") && (rule.data?.event === EFFECT_ENDED)) ) return [];
    if ( creatorRef && enchantmentsOf(game, String(enchantment?.key), creatorRef)
      .some(other => (other.effect !== effect) && (other.at === (Number(enchantment?.at) || 0))) ) return [];
    const actor = (creatorRef ? await fromUuid?.(creatorRef) : parent) as PlacedActor | null;
    if ( !actor ) return [];
    const endedBy = (typeof options?.wildpath?.endedBy === "string") ? options.wildpath.endedBy : null;
    return dispatch(EFFECT_ENDED, {actor, token: creatureToken(actor), data: {effectId: effect.id, ...(endedBy ? {endedBy} : {})},
      owners: [effect]});
  }

  /**
   * Gear its creature carries was equipped or attuned to (the updateItem hook): `gear.equipped`, then `gear.attuned`, which
   * only that Item's own Triggers answer. Not gear that came so (created, given, imported) nor an import or refresh written
   * over it, whose change names every field whether it changed or not. Only the active GM dispatches.
   */
  async function onGearChanged(item: Owner & {parent?: unknown}, changed: {system?: {active?: boolean; attunement?: string}} | null,
    options: {diff?: boolean; recursive?: boolean} = {}) {
    const actor = item.parent as PlacedActor | null;
    if ( !isActiveGM() || !actor || (item.type !== "gear") || (options.diff === false) || (options.recursive === false)
      || sourceSuppressed(item, actor) ) return [];
    const events = [...(changed?.system?.active === true ? [GEAR_EQUIPPED] : []), ...(changed?.system?.attunement === "attuned" ? [GEAR_ATTUNED] : [])];
    const states = [];
    if ( events.length ) await grantedPoolsStored(actor);
    for ( const type of events ) states.push(...await dispatch(type, {actor, token: creatureToken(actor), owners: [item]}));
    return states;
  }

  /**
   * Once the pools its gear just began to grant are stored: the client that put the gear on stores them (syncItemRecords),
   * maybe a player's, after this client hears of the change, and a Trigger's "only the first time" counter is one of them.
   * shortcut: looked for every 50 ms, given up on after 5 seconds; upgrade if that client can tell when it is done.
   */
  async function grantedPoolsStored(actor: PlacedActor) {
    const {grantedPoolsMissing, toObject} = actor as {grantedPoolsMissing?(pools: unknown[]): unknown[]; toObject?(source: boolean): {system: {pools?: unknown[]}}};
    const missing = () => grantedPoolsMissing?.call(actor, toObject?.call(actor, true).system.pools ?? []).length;
    for ( let tries = 0; missing() && (tries < 100); tries += 1 ) await new Promise(resolve => setTimeout(resolve, 50));
  }

  /**
   * An effect created on a creature (the createActiveEffect hook) that gives it a status none of its other enabled effects
   * already gave: `effect.applied` on that creature, tagged `status:<id>` for each newly gained status, with
   * `event.data` `{effectId, statuses}`. Its own Items' and effects' Triggers answer it (a Flumph's Prone Deficiency,
   * `match: {tagsAny: ["status:prone"]}`), whoever applied it: an Action, a fall, the GM's Token HUD. A status it
   * already had (a second source's Prone, Q19) is no new one, so a Trigger applying its own status never answers itself.
   * A rollback's restore (`{wildpath: {rollback: true}}`) and a condition moved from a ridden creature to its body
   * (`{wildpath: {applied: false}}`, giveFormConditions) are no new effect; a suppressed one (a condition its creature
   * is immune to) gives no status. Only the active GM dispatches.
   * shortcut: an Action's effect raises it as it lands, so a later rollback of that Action cannot take its Triggers back
   * (as a fall's Prone); defer it to the transaction's afterCommit, as effect.ended does, if that shows in play.
   */
  async function onEffectCreated(effect: {id?: string; disabled?: boolean; isSuppressed?: boolean; parent?: unknown;
    statuses?: Iterable<string>}, options: {wildpath?: {rollback?: boolean; applied?: boolean}} = {}) {
    const actor = effect?.parent as (PlacedActor & {documentName?: string; effects?: Iterable<{disabled?: boolean;
      isSuppressed?: boolean; statuses?: Iterable<string>}>}) | null;
    if ( !isActiveGM() || effect?.disabled || effect?.isSuppressed || options?.wildpath?.rollback
      || (options?.wildpath?.applied === false) || (actor?.documentName !== "Actor") ) return [];
    const had = new Set([...(actor.effects ?? [])].filter(other => (other !== effect) && !other.disabled && !other.isSuppressed)
      .flatMap(other => [...(other.statuses ?? [])]));
    const statuses = [...new Set(effect.statuses ?? [])].filter(status => !had.has(status));
    if ( !statuses.length ) return [];
    return dispatch(EFFECT_APPLIED, {actor, token: creatureToken(actor), data: {effectId: effect.id, statuses},
      tags: statuses.map(status => `status:${status}`)});
  }

  /**
   * World time moved on by `seconds` (the updateWorldTime hook's dt): each creature's `time.elapsed` Triggers, with its
   * Token (an interval with `around` acts on those around it). Active GM only; one time change at a time, so two never
   * count the same carry.
   */
  let worldTimeQueue: Promise<unknown> = Promise.resolve();
  function onWorldTime(seconds: number, worldTime=worldTimeOf(game as never)) {
    // Nothing to run: not the queue, which may still hold an earlier change's failure.
    if ( !isActiveGM() || !(seconds > 0) ) return Promise.resolve();
    worldTimeQueue = worldTimeQueue.catch(() => {}).then(async () => {
      const creatures = creaturesWithEffects<PlacedActor>(game, (delta, base) => [delta, base].some(stored => countsTime(stored) || runsOut(stored)));
      for ( const actor of creatures ) {
        // An event reads the light on its Scene, which asks every creature there: only for one with something to run.
        if ( countsTime(actor as StoredCreature) ) await dispatch(TIME_ELAPSED, {actor, token: creatureToken(actor), data: {seconds, worldTime}});
      }
    });
    return worldTimeQueue;
  }

  /** An effect or Item of a creature came or changed: one that can breathe by it does at once, not as its turn ends. */
  async function onBreathChanged(document: {parent?: unknown}) {
    const parent = document.parent as {documentName?: string; parent?: unknown} | null | undefined;
    const actor = ((parent?.documentName === "Item") ? parent.parent : parent) as SuffocatingActor | null | undefined;
    if ( !isActiveGM() || !([...(actor?.effects ?? [])] as SuffocatingEffect[]).some(entry => entry.statuses?.has?.("suffocating")) ) return;
    await breatheFreely(actor!, creatureToken(actor as never) as AutomationToken | null);
  }

  /** A creature repeats now the saves of these effects of its (`ends.instead.repeatSave`). */
  const repeatSaves = (actor: AutomationActor, token: AutomationToken | null, effectIds: string[]) => dispatch(SAVE_NOW, {actor, token, data: {effectIds}});

  return {onRound, onBreathChanged, onGearChanged, repeatSaves, dispatch, useActions, raisePoolChanges, report, handleQuery, releaseStored, handleRelease, onEffectCreated, onEffectDeleted, onWorldTime};
}
