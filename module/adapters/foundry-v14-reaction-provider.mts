import {actionDefinitionFromAction, usedDefinition} from "../helpers/action-definitions.mjs";
import {createReactionTrigger, reactionPolicyOf} from "../helpers/automation-events.mjs";
import {creatureFacts} from "../helpers/creature-facts.mjs";
import {commonAction} from "../helpers/common-actions.mjs";
import {combatTurnKey, fightOf, movementTracked, requiresContext} from "../helpers/combat.mjs";
import {areaBarsReach, sceneAreas} from "./foundry-v14-persistent-areas.mjs";
import {pickEligible, reactionTargetTokenId} from "../resolvers/reaction-resolver.mjs";
import {evaluateValueExpression} from "../helpers/value-expressions.mjs";
import {CREATURE_SIZE_ORDER, feetApart, feetToFields, fieldsToFeet, footprintDistance} from "../helpers/grid-footprints.mjs";
import {createFoundryV14TacticalGridAdapter, foundryTokenCreatureSize} from "./foundry-v14-tactical-grid-adapter.mjs";
import {ineligibleTarget, placeContext, tokenSees} from "./foundry-v14-senses.mjs";
import {type HostileTurn, tokensHostile} from "./foundry-v14-hostility.mjs";
import {combatOf, deadCreature, ownTurnCombat, planeOf} from "./foundry-v14-creature-tokens.mjs";
import {movedToward} from "./foundry-v14-forced-movement.mjs";
import {alliedTokens, tokenDistance} from "./foundry-v14-auras.mjs";
import {type ActsFrom, type OriginToken, actingOrigins, standingFrom} from "./foundry-v14-acting-origin.mjs";
import {canActFrom} from "../helpers/acting-origin.mjs";
import {publicName} from "../helpers/entity-refs.mjs";
import {piercesIllusion} from "../helpers/senses.mjs";
import {foundryActorSystemSnapshot} from "./foundry-v14-actor-system-adapter.mjs";
import {attunementLets, carriedAction, conditionsFrom, effectActionDefinition, effectGiverActor, hostedRules, ruleAttuned, markedBy, shownName, speciesFacts, summonedOwners} from "../helpers/effect-sources.mjs";
import {bindOwn, bindRelated, evaluatePredicate} from "../helpers/predicates.mjs";
import {actionTags} from "../helpers/rule-elements.mjs";
import {withReplacedCosts} from "../helpers/action-configuration.mjs";
import {isUnprepared} from "../helpers/spellcasting.mjs";

type Data = Record<string, unknown>;

interface ItemLike {
  readonly id: string;
  readonly type?: string;
  readonly system?: {active?: boolean; attunement?: string; ruleElements?: readonly Data[]; definition?: {id?: string; attunement?: string}};
  readonly flags?: {wildpath?: {reactionPolicy?: string; grantedBy?: string | null; source?: {identifier?: string}; castOption?: {effects?: readonly Data[]} | null}};
  readonly effects?: Iterable<EffectLike>;
}

interface EffectLike {
  readonly id: string;
  readonly name?: string;
  readonly disabled?: boolean;
  readonly isSuppressed?: boolean;
  readonly system?: {ruleElements?: readonly Data[]; level?: number | null};
  readonly flags?: {wildpath?: {conditionEffect?: {sourceRef?: string | null}; enchantment?: Data}};
}

/**
 * An Item's own rules and its working bindings' (an Item enchantment, enabled and unsuppressed), `{{host}}` in them the
 * Item (hostedRules), so a binding's reaction Trigger carrying its Action (a magic piece of ammunition's hit rider on
 * `weapon:{{host}}`) is offered as the Item's own, never an Action to use by hand.
 */
function itemRules(item: ItemLike): readonly Data[] {
  return [...(item.system?.ruleElements ?? []).filter(rule => ruleAttuned(rule, item)), ...[...(item.effects ?? [])]
    .filter(effect => effect.flags?.wildpath?.enchantment && !effect.disabled && !effect.isSuppressed)
    .flatMap(effect => (hostedRules as (effect: unknown) => Data[])(effect))];
}

interface ActorLike {
  readonly id: string;
  readonly uuid: string;
  readonly items?: Iterable<ItemLike>;
  readonly effects?: Iterable<EffectLike>;
  readonly statuses?: Set<string>;
  readonly flags?: {wildpath?: {slotSpellTurn?: string | null; onceUsed?: Record<string, string | null>}};
  readonly system?: unknown;
  getOpportunityAttackAvoidance?(): {always: boolean; movementModes: string[]; feet?: number; from?: string[]};
  forbiddingRule?(definition: unknown): unknown;
  readonly hasPlayerOwner?: boolean;
}

interface TokenLike {
  readonly id: string;
  readonly uuid?: string;
  readonly actor?: ActorLike | null;
  readonly disposition?: number;
  readonly hidden?: boolean;
}

interface SceneLike {
  readonly tokens?: Iterable<TokenLike>;
  readonly grid?: {distance?: number};
}

interface ProviderContext {
  readonly intent?: {sceneRef?: unknown; tokenRef?: unknown} | null;
  /** Resolved documents win over the intent's refs (the native path's refs are not plain UUIDs). */
  readonly scene?: SceneLike | null;
  readonly token?: TokenLike | null;
  /** The Action's own turns to hostility (hostileTurns: a neutral creature it attacks, or attacking), before they are recorded. */
  readonly turned?: readonly HostileTurn[] | null;
  /** Nobody deals its damage (`metadata.sourceless`: a condition's, a fall's), though it runs on the creature it hurts. */
  readonly sourceless?: boolean;
  /**
   * "action": for an Action, which no reaction to movement answers, so none is worked out. "step": for one step of a move,
   * only the reactions to movement, so a step nobody answers asks nothing more; else every one (an Action's among them, for
   * what answers a reaction to the step).
   */
  readonly resolutionKind?: string;
}

const MOVEMENT_EVENT = "movement.transition-proposed";
// The JS builders are untyped; these are the only places their shapes are asserted.
const reactionTrigger = createReactionTrigger as (options: Data) => Data;
const policyOf = reactionPolicyOf as (item: ItemLike) => string;
const common = commonAction as unknown as (actor: unknown, id: string, options?: {localize?: (key: string) => string;
  meets?: (definition: Data) => boolean}) => ItemLike | null;
const reactionTarget = reactionTargetTokenId as (definition: unknown, reactor: string, event: unknown) => string | null;
const localize = (key: string) => (globalThis as {game?: {i18n?: {localize(key: string): string}}}).game?.i18n?.localize(key) ?? key;
const format = (key: string, data: Data) => (globalThis as {game?: {i18n?: {format(key: string, data: Data): string}}}).game?.i18n?.format(key, data) ?? key;
const tokenById = (scene: SceneLike, id: string | null | undefined) => [...scene.tokens!].find(token => token.id === id) ?? null;
/** `object[key]`, worked out by `make` when first read. */
function lazy<T>(object: Record<string, T>, key: string, make: () => T) {
  let memo: T | null = null;
  Object.defineProperty(object, key, {enumerable: true, get: () => (memo ??= make())});
}
/** `trigger` offered only while `gate` holds too. */
const withGate = (trigger: Data, gate: Data) => ({...trigger, predicate: trigger.predicate ? {all: [trigger.predicate, gate]} : gate});
/** An Opportunity Attack's trigger: a hostile creature this reactor can see leaves its reach. */
// 2024: only a creature's own movement provokes; being pushed or teleported does not. A native move holds the Token where
// its step starts, so sight is judged there. shortcut: a staged move (executeMovementIntent) keeps its Token at its origin
// until it commits, and is judged there; upgrade when tokenSees takes a footprint.
const OPPORTUNITY_PREDICATE = {all: [
  {equals: {path: "event.data.relations.{self}.leavesReach", value: true}},
  {equals: {path: "event.data.relations.{self}.context.hostile", value: true}},
  {not: {oneOf: {path: "event.data.movementKind", values: ["forced", "teleport"]}}},
  {equals: {path: "toSource.{self}.sees", value: true}}
]};
// At its own costs: a creature's Readied (common Ready) swaps only the Actions it uses itself, not those its reactions answer with.
const definitionFor = (item: ItemLike, options: {actor?: ActorLike} = {}) => (actionDefinitionFromAction as (item: ItemLike, options: Data) =>
  {ok: boolean; definition?: Data | null})(item, {...options, readied: false});

/**
 * Production reaction services, derived from the world: every other Token on the acting Token's Scene whose
 * Actor has an active Item with a `Trigger` RuleElement of kind `reaction` becomes a reactor, for any event
 * (movement steps, `action.declared`, `attack.hit`, ...). The trigger's Action is the Item itself (an Action
 * Item) or the Action named by `data.reaction.actionId` (on an Action Item, another Action it answers with).
 * Reactors to movement also become observers: reach in fields from that Action's reach range, hostility from tokensHostile. `{self}` stands for this
 * reactor's Token id in predicate paths (`event.data.relations.{self}.leavesReach`) and in `match` values
 * (`match: {targetTokenId: "{self}"}`: "an attack on me"). Each event's predicates also see every reactor's relation to
 * its source (`toSource.{self}`: relationsToSource).
 */
export function createFoundryReactionProvider({resolve = defaultResolve} = {}) {
  return function reactionServices(context: ProviderContext = {}) {
    const scene = context.scene ?? resolve(context.intent?.sceneRef) as SceneLike | null;
    const mover = context.token ?? resolve(context.intent?.tokenRef) as TokenLike | null;
    if ( !scene?.tokens || !mover ) return {};
    const turns = context.turned ?? [];
    const triggers: Data[] = [];
    const observers: Data[] = [];
    const gates: Array<{key: string; spec: RedirectSpec; token: TokenLike}> = [];
    // Those made from another creature's space, by trigger id: the reactor's Token as if it stood there (standingFrom).
    const elsewhere = new Map<string, {key: string; stands: TokenLike; viewer: TokenLike; token: TokenLike}>();
    // 2024 Disengage: the mover's movement provokes no Opportunity Attacks this turn; Flyby: none while it flies.
    const avoided: {always: boolean; movementModes: string[]; feet?: number; from?: string[]} = mover.actor?.getOpportunityAttackAvoidance?.()
      ?? {always: false, movementModes: []};
    // Its first `feet` of each move, as whole steps of the grid.
    const avoidance = {...avoided, steps: Math.floor((avoided.feet ?? 0) / (Number(scene.grid?.distance) || 5))};
    const free = (mover.actor?.statuses?.has("disengaged") === true) || avoidance.always;
    // Outside a started encounter movement is not tracked, and provokes nothing (no Opportunity Attacks).
    const tracked = (context.resolutionKind !== "action") && movementTracked(mover.actor);
    const wanted = (event: string) => ((context.resolutionKind === "step") ? event.startsWith("movement.") : (tracked || (event !== MOVEMENT_EVENT)));
    for ( const token of scene.tokens ) {
      if ( !token.actor ) continue;
      // Its own Action's outcome (2014 Divine Smite: "when you hit"): only its triggers bound to `sourceTokenId: "{self}"`,
      // those on itself (`targetTokenId: "{self}"`: Stone's Endurance when it falls or bleeds), and those on another creature's
      // Action (`notSourceTokenId: "{self}"`), for the reactions to its own: it may Counterspell a Counterspell.
      if ( token.id === mover.id ) {
        const own = ownActionReactions(token, wanted);
        triggers.push(...own.map(entry => entry.trigger));
        gates.push(...own.flatMap(entry => entry.gate ?? []));
        continue;
      }
      // One on another plane than the acting creature (planeOf: an Ethereal one, a Banished one's hidden Token) reacts to
      // nothing it does, as neither can target the other.
      if ( planeOf(token.actor) !== planeOf(mover.actor) ) continue;
      const disengaged = free || Boolean(avoided.from?.some(id => markedBy(token.actor, mover.actor, id)));
      // A creature that can't make Opportunity Attacks (Staggering Blow) reacts to no movement.
      const staggered = token.actor.statuses?.has("no-opportunity-attacks") === true;
      // One made as an Opportunity Attack (`asOpportunity`: War Caster's spell) is gated as the common one, Disengage too.
      const reactions = tokenReactions(token, {avoided: avoidance, scene, wanted}).filter(entry =>
        !(staggered && (entry.event === MOVEMENT_EVENT)) && !(disengaged && (entry.data.asOpportunity === true)));
      // Its Opportunity Attack costs the most here (every rule on its creature counts in it), and each step of a move asks
      // again: worked out once, and only where something reads it.
      let memo: ReturnType<typeof opportunityDefinition> | undefined;
      const opportunity = () => ((memo === undefined) ? (memo = opportunityDefinition(token)) : memo);
      const hostile = tokensHostile(token, mover);
      // Every creature makes Opportunity Attacks (Baldur's Gate 3) on a hostile one, unless an Item of its own reacts to
      // movement, even one switched off or set to Never.
      if ( tracked && hostile && !disengaged && !staggered && !ownsMovementReaction(token) ) reactions.push(...opportunityAttack(token, opportunity(), avoidance));
      triggers.push(...reactions.map(entry => entry.trigger));
      gates.push(...reactions.flatMap(entry => entry.gate ?? []));
      // Its Opportunity Attacks from there too, where a feature lets it attack or cast as if it stood in another's space.
      const movable = reactions.filter(entry => (entry.data.asOpportunity === true) && canActFrom(entry.definition));
      for ( const {from, origin} of (movable.length ? opportunityOrigins(token, mover) : []) ) {
        const key = `${token.id}@${origin.id}`;
        const stands = standingFrom(token as OriginToken, origin as OriginToken) as TokenLike;
        for ( const entry of movable ) {
          const trigger = fromOrigin(entry, {key, tokenId: token.id, from, origin});
          triggers.push(trigger);
          elsewhere.set(String(trigger.id), {key, stands, viewer: (from.sight === "own") ? token : stands, token});
        }
        observers.push({id: key, token, from: stands, needsSight: true, context: {hostile},
          reachFields: reachFields(opportunity()?.definition ?? movable[0]!.definition, scene)});
      }
      const watching = reactions.filter(entry => entry.event === MOVEMENT_EVENT);
      // An `asOpportunity` reaction watches its creature's Opportunity Attack reach, not its own Action's range; a
      // `besideOpportunity` one judges its own reach in its predicate, so it leaves the shared reach alone (0).
      const opportunityReach = watching.some(entry => entry.data.asOpportunity === true) ? opportunity()?.definition : null;
      if ( watching.length ) observers.push({
        id: token.id,
        token,
        reachFields: Math.max(...watching.map(entry => (entry.data.besideOpportunity === true) ? 0
          : reachFields(((entry.data.asOpportunity === true) ? opportunityReach : null) ?? entry.definition, scene))),
        // Every reaction it has needs to see the mover: the token ruler warns of none while it can't.
        needsSight: watching.every(entry => entry.data.asOpportunity === true),
        context: {hostile}
      });
    }
    // A lasting area's reach bar (`bars.attacks`: Antilife Shell) keeps a reaction from reaching across its edge as it keeps an
    // Action (the authority's AreaBarredReach): one whose creature the event fixes (an Opportunity Attack's mover where its
    // step starts, a Riposte's attacker) is not offered while the bar holds (`reachBarred.<key>`, worked out when read).
    // shortcut: a reaction that picks its creature as it runs (`targetChoice` "creatures" or "around") is not judged; filter
    // its pick (redirectCandidates) once a reach-barred pick matters.
    const reachGates: Array<{key: string; token: TokenLike; definition: Data}> = [];
    if ( sceneAreas(scene as never).some(({flag}) => flag.persistence?.bars?.attacks != null) ) triggers.forEach((trigger, index) => {
      const definition = (trigger.reaction as {action?: Data} | undefined)?.action;
      const from = (definition?.targetChoice as {from?: string} | undefined)?.from;
      const owner = elsewhere.get(String(trigger.id))?.stands ?? tokenById(scene, (trigger.owner as {tokenId?: string} | undefined)?.tokenId);
      if ( !definition || !owner || ["self", "area"].includes(String((definition.targeting as {type?: string} | undefined)?.type))
        || ["self", "creatures", "around"].includes(String(from)) ) return;
      const key = String(trigger.id).replace(/\./g, "_");
      reachGates.push({key, token: owner, definition});
      triggers[index] = withGate(trigger, {not: {equals: {path: `reachBarred.${key}`, value: true}}});
    });
    // Its Action's `targeting.eligible`, judged on the creature the event fixes as its target, as a declared target is: not
    // offered while that creature fails it (`eligible.<key>`, worked out when read). A picked one is judged by its pick.
    const eligibleGates: Array<{key: string; token: TokenLike; definition: Data; predicate: unknown}> = [];
    triggers.forEach((trigger, index) => {
      const definition = (trigger.reaction as {action?: Data} | undefined)?.action;
      const predicate = (definition?.targeting as {eligible?: unknown} | undefined)?.eligible;
      const owner = predicate ? tokenById(scene, (trigger.owner as {tokenId?: string} | undefined)?.tokenId) : null;
      if ( !definition || !owner || ((definition.targeting as {type?: string}).type === "area")
        || ["creatures", "around"].includes(String((definition.targetChoice as {from?: string} | undefined)?.from)) ) return;
      const key = String(trigger.id).replace(/\./g, "_");
      eligibleGates.push({key, token: owner, definition, predicate});
      triggers[index] = withGate(trigger, {equals: {path: `eligible.${key}`, value: true}});
    });
    // Each reactor's relation to the event's source (`toSource`), and to the first creature it damages or targets
    // (`toTarget`, that creature itself as `self`: Interception, Cloud Rune), and to the area its Action placed (`toArea`:
    // relationsToArea); and that creature's effects by name
    // (`targetEffects.<slug>`: Protective Bond's other bonded creature) and creature type (`targetType`: a Smite's
    // Undead or Fiend), and the source's (`sourceType`); and the statuses it has from each reactor
    // (`targetFrom.{self}.<status>`: Superior Hunter's Prey's own Hunter's Mark), worked out only when a predicate reads them.
    return triggers.length ? {reactions: {triggers, context: ({event}: {event?: Data}) => {
      const targetId = ((event?.targets as Data[] | undefined)?.[0]?.tokenId ?? null) as string | null;
      const target = targetId ? tokenById(scene, targetId) : null;
      const targetFrom: Record<string, Data> = {};
      for ( const token of scene.tokens! ) {
        if ( token.actor ) lazy(targetFrom, token.id, () => (target?.actor
          ? (conditionsFrom as unknown as (holder: unknown, source: unknown) => Data)(target.actor, token.actor) : {}));
      }
      // Each gated pick: whether a creature around it qualifies, other than the event's source, its first target and the
      // reactor (redirectChoice's own exclusions). A retarget's is around the creature its child acts on: the event's
      // target for a reaction to its own Action, else the event's source (createChildState).
      const sourceId = (event?.source as Data | undefined)?.tokenId as string | undefined;
      const redirectable: Record<string, boolean> = {};
      for ( const {key, spec, token} of gates ) {
        const around = (spec.aroundTarget ? ((sourceId === token.id) ? targetId : sourceId) : (spec.around ?? token.id)) ?? null;
        lazy(redirectable, key, () => redirectTokens(scene, {around, viewer: token.id,
          range: Number(spec.range) || 5, notHostile: spec.notHostile === true, notAllied: spec.notAllied === true, eligible: spec.eligible ?? null, turns,
          exclude: spec.exclude ?? [sourceId, targetId as string, token.id].filter((id): id is string => !!id)}).length > 0);
      }
      const reachBarred: Record<string, boolean> = {};
      for ( const {key, token, definition} of reachGates ) lazy(reachBarred, key, () => reachBarredFor(scene, token, definition, event));
      const eligible: Record<string, boolean> = {};
      for ( const {key, token, definition, predicate} of eligibleGates ) {
        Object.defineProperty(eligible, key, {enumerable: true, get: () =>
          !ineligibleTarget(predicate, tokenById(scene, reactionTarget(definition, token.id, event)) as never, token as never)});
      }
      const sourceToken = tokenById(scene, sourceId);
      const combat = combatOf(sourceToken) as {started?: boolean; round?: number} | null;
      return {
        // A reactor's system data, for a cost worked out from its own pools (collectReactionWindows).
        systemOf: (tokenId: string) => {
          const reactor = tokenById(scene, tokenId)?.actor;
          return reactor ? foundryActorSystemSnapshot(reactor as never) : null;
        },
        // The creature types of its target and of its source (`sourceType`: Holy Aura's Fiend or Undead attacker).
        ...creatureFacts(target?.actor, "target"), ...creatureFacts(sourceToken?.actor, "source"),
        // The round of the source's started combat, null outside one: with `ownTurn`, round 1 is the reactor's first turn.
        round: combat?.started ? (combat.round ?? null) : null,
        // Whether it is the source's own turn there ("when a creature hits on its turn"), null outside one.
        sourceTurn: combat?.started ? Boolean(ownTurnCombat(sourceToken as never)) : null,
        // Damage nobody deals has no creature to see or be hostile to (Cutting Words' "a creature makes a damage roll").
        toSource: (context.sourceless && (event?.type === "damage.applied")) ? {}
          : withElsewhere(relationsToSource(scene, event, {turns}), scene, sourceToken, elsewhere), toTarget: relationsToSource(scene, {source: {tokenId: targetId}}, {includeSource: true, turns}),
        toArea: relationsToArea(scene, event),
        targetFrom, redirectable, reachBarred, eligible,
        targetEffects: Object.fromEntries([...(target?.actor?.effects ?? [])].filter(effect => !effect.disabled && !effect.isSuppressed)
          .map(effect => [slug(effect.name), true])),
        // Its species by name and family (`targetSpecies.elf`: a Ghoul's Claw spares elves).
        targetSpecies: speciesFacts(target?.actor),
        // That creature's Hit Points as they stand now (`targetHealth.value`; on `attack.hit`, before its damage: "a creature
        // that has fewer than 100 Hit Points"), null with no creature, so a number check on it fails.
        targetHealth: healthOf(target?.actor?.system as {resources?: {health?: {value?: number; max?: number; temp?: number}}} | undefined)};
    }},
      ...(observers.length ? {movement: {observers}} : {})} : {};
  };
}

/**
 * The creatures whose space `token`'s creature may make an Opportunity Attack from against `mover` (the owner, 2026-12-30):
 * those an Action it can use now, or a choice on one, lets it attack or cast from (`actsFrom`, `act-from`), whatever that
 * Action is. Not by a choice with a cost of its own, which pays for one use.
 */
function opportunityOrigins(token: TokenLike, mover: TokenLike): Array<{from: ActsFrom; origin: TokenLike}> {
  const actor = token.actor!;
  const items = [...(actor.items ?? [])];
  const acts = (effects: unknown) => ((effects ?? []) as Data[]).filter(effect => effect?.type === "act-from");
  const chosen = (definition: Data | null | undefined) => ((definition?.configuration ?? []) as Data[])
    .flatMap(choice => (choice?.options ?? []) as Data[]).filter(option => !((option?.effects ?? []) as Data[]).some(effect => effect?.type === "add-cost"))
    .flatMap(option => acts(option?.effects));
  // Most creatures have none: their Items as written say so before any Action is worked out.
  const option = items.some(item => acts(item.flags?.wildpath?.castOption?.effects).length);
  const written = (item: ItemLike) => { const definition = item.system?.definition as Data | undefined;
    return option || Boolean(definition?.actsFrom) || (chosen(definition).length > 0); };
  const requiresMet = requiresChecker(token);
  const froms = items.filter(item => (item.type === "action") && (item.system?.active !== false) && !(isUnprepared as (item: unknown) => boolean)(item) && written(item))
    .flatMap(item => {
      const definition = definitionFor(item, {actor}).definition;
      return (definition && requiresMet(definition)) ? [definition.actsFrom, ...chosen(definition).map(effect => effect.actsFrom)] : [];
    }).filter(Boolean) as ActsFrom[];
  // One the GM hid is left out of a player's.
  const found = new Map(froms.flatMap(from => actingOrigins(from, token as OriginToken, {user: {isGM: !actor.hasPlayerOwner}})
    .map(origin => [origin.id, {from, origin: origin as TokenLike}] as const)));
  found.delete(mover.id);
  return [...found.values()];
}

/**
 * A reaction's Action without the options that use it from another creature's space (`act-from`), nor a choice they leave
 * empty: the reaction offered already says where it is made from (fromOrigin), so such an option would move, or pay for, nothing.
 */
function whereOffered(definition: Data): Data {
  const moves = (option: Data) => ((option?.effects ?? []) as Data[]).some(effect => effect?.type === "act-from");
  const choices = (definition.configuration ?? []) as Data[];
  if ( !choices.some(choice => ((choice?.options ?? []) as Data[]).some(moves)) ) return definition;
  return {...definition, configuration: choices.flatMap(choice => {
    const options = ((choice?.options ?? []) as Data[]).filter(option => !moves(option));
    if ( options.length === ((choice?.options ?? []) as Data[]).length ) return [choice];
    return ((options.length > 1) || (options[0]?.effects as Data[] | undefined)?.length) ? [{...choice, options}] : [];
  })};
}

/** An Opportunity Attack of `tokenId`'s made from `origin`'s space: its step's relations and sight are those under `key`. */
function fromOrigin({trigger, definition}: {trigger: Data; definition: Data}, {key, tokenId, from, origin}: {key: string; tokenId: string; from: ActsFrom; origin: TokenLike}): Data {
  const {name} = publicName(origin as {name?: string}) as {name?: string};
  const action = {...definition, actsFrom: from, ...(name ? {label: format("WILDPATH.REACTIONS.FromSpace", {action: String(definition.label ?? ""), name})} : {})};
  const moved = (part: unknown): unknown => Array.isArray(part) ? part.map(moved) : (part && (typeof part === "object"))
    ? Object.fromEntries(Object.entries(part).map(([field, value]) => [field, ((field === "path") && (typeof value === "string"))
      ? value.replace(`event.data.relations.${tokenId}.`, `event.data.relations.${key}.`).replace(`toSource.${tokenId}.`, `toSource.${key}.`) : moved(value)])) : part;
  return {...trigger, id: `${String(trigger.id)}@${origin.id}`, predicate: moved(trigger.predicate), reaction: {...(trigger.reaction as Data), action},
    payload: {...(trigger.payload as Data | undefined), actFrom: {tokenId: origin.id}}};
}

/** `relations` with each reactor's from another space too (`toSource.<key>`): how far, and whether it sees `source` from there. */
function withElsewhere(relations: Record<string, Relation>, scene: SceneLike, source: TokenLike | null,
  elsewhere: ReadonlyMap<string, {key: string; stands: TokenLike; viewer: TokenLike; token: TokenLike}>) {
  if ( source?.actor ) for ( const {key, stands, viewer, token} of elsewhere.values() ) {
    if ( key in relations ) continue;
    lazy(relations, key, () => ({...relations[token.id]!, distance: tokenDistance(stands as never, source as never),
      sees: tokenSees(scene, viewer, source, {distance: tokenDistance(viewer as never, source as never)})}));
  }
  return relations;
}

/**
 * Whether a lasting area's reach bar keeps `token`'s reaction (`definition`) from its creature on `event` (reactionTargetTokenId),
 * judged where a moving creature's step starts (`event.data.previous`), not where its Token is.
 */
function reachBarredFor(scene: SceneLike, token: TokenLike, definition: Data, event: Data | undefined) {
  const targetId = reactionTarget(definition, token.id, event);
  const target = targetId ? tokenById(scene, targetId) : null;
  const step = (targetId === (event?.source as Data | undefined)?.tokenId)
    ? ((event?.data as {previous?: {fields?: Data[]}} | undefined)?.previous?.fields ?? null) : null;
  return !!target && !!areaBarsReach(token as never, target as never, definition, {targetFields: step});
}

/** A creature's Hit Points, `{value, max, temp}` from `system.resources.health`, or null when it has none. */
const healthOf = (system?: {resources?: {health?: {value?: number; max?: number; temp?: number}}}) => {
  const health = system?.resources?.health;
  return health ? {value: health.value ?? null, max: health.max ?? null, temp: health.temp ?? 0} : null;
};

/** A name as a key: lower case, words joined by hyphens ("Bonded" → "bonded"). */
const slug = (name: unknown) => String(name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/**
 * The reactions an effect on its creature gives it (a Trigger carrying its own Action, `data.action`: Protective Bond on
 * Emboldening Bond's "Bonded"), each as an Item of its own so it is offered like any other. One naming `giverItem` is
 * there only while the creature that gave the effect has that feature (its identifier: "protective-bond"), read as the
 * predicate `{related: {creature: "giver", predicate: {hasFeature}}}`; a `related` part of its trigger predicate is judged
 * now, on the effect's giver (bindRelated: Expansive Bond's 60 feet), as the event's context names neither.
 */
export function effectReactionItems(actor: ActorLike, {fromUuidSync = (globalThis as {fromUuidSync?: (uuid: string) => unknown}).fromUuidSync}:
  {fromUuidSync?: ((uuid: string) => unknown) | undefined} = {}): ItemLike[] {
  return [...(actor.effects ?? [])].filter(effect => !effect.disabled && !effect.isSuppressed).flatMap(effect =>
    (effect.system?.ruleElements ?? []).filter(element => (element.type === "Trigger") && (element.data as Data | undefined)?.action)
      .flatMap(element => {
        const {action, giverItem, policy, ...data} = element.data as Data & {action: Data; giverItem?: string; policy?: string};
        // Its giver as every other rule on the effect reads it (its sourceRef, else its originRef).
        const giver = () => (effectGiverActor as (effect: unknown, fromUuidSync: unknown) => unknown)(effect, fromUuidSync);
        const related = {actor, related: {giver}};
        const judge = evaluatePredicate as (predicate: unknown, context: Data) => {ok: boolean};
        if ( giverItem && !judge({related: {creature: "giver", predicate: {hasFeature: giverItem}}}, related).ok ) return [];
        for ( const key of ["triggerPredicate", "eventPredicate", "predicate"] ) {
          if ( data[key] ) data[key] = (bindRelated as (predicate: unknown, context: Data) => unknown)(data[key], related);
        }
        // Its giver's DC worked out now, and its effect's level (effectActionDefinition); none without a giver to read.
        const definition = (effectActionDefinition as (effect: unknown, action: Data, options: Data) => Data | null)(effect, action, {fromUuidSync});
        if ( !definition ) return [];
        return [{id: `${effect.id}-${String(element.id ?? "reaction")}`, type: "action", name: String(action.label ?? effect.name ?? ""),
          system: {active: true, definition: definition as {id?: string}, ruleElements: [{...element, data}]},
          // One that is no choice (Sanctuary's ward) is used at once (`policy: "always"`).
          ...(policy ? {flags: {wildpath: {reactionPolicy: policy}}} : {})}];
      }));
}

/** Whether an Action's own `requires` holds, read as the bar and the authority read it (its creature, and where its Token stands). */
function requiresChecker(token: TokenLike) {
  const actor = token.actor!;
  let place: Data | null = null;
  return (definition: Data) => !definition.requires || (evaluatePredicate as (predicate: unknown, context: Data) => {ok: boolean})(
    definition.requires, {...(requiresContext as (actor: unknown) => Data)(actor), ...(place ??= placeContext(token as never)),
      actorSystem: actor.system ?? null, tags: definition.tags ?? []}).ok;
}

/** `token`'s own reactions, to the events `wanted` admits. */
function tokenReactions(token: TokenLike, {avoided = {}, scene, wanted}: {avoided?: Avoided; scene?: SceneLike; wanted: (event: string) => boolean}) {
  const actor = token.actor!;
  // Its summoner's rules last (summonedOwners), each an owner of its Triggers like an Item.
  const items = [...(actor.items ?? []), ...effectReactionItems(actor), ...(summonedOwners as (actor: unknown) => ItemLike[])(actor)];
  // A magic item's reaction needs its item equipped and, when it needs attunement, attuned (2024), as using it does; a
  // spell its creature has not prepared is not cast as a reaction either (Item#use refuses it by hand).
  const usable = (item: ItemLike) => {
    if ( (item.system?.active === false) || (isUnprepared as (item: unknown) => boolean)(item) ) return false;
    const gear = item.flags?.wildpath?.grantedBy ? items.find(entry => entry.id === item.flags?.wildpath?.grantedBy) : null;
    return !(gear && ((gear.system?.active === false) || !attunementLets(gear, item.system?.definition?.attunement)));
  };
  const requiresMet = requiresChecker(token);
  return items.flatMap(item => {
    if ( !usable(item) ) return [];
    // `{item}` in a match: the gear that brought it, so any attack of that gear answers, else the Item itself.
    const granter = items.find(entry => entry.id === item.flags?.wildpath?.grantedBy);
    const itemId = String(((granter?.type === "gear") ? granter : item).id);
    return itemRules(item).flatMap(element => {
      const data = (element.data ?? {}) as Data;
      if ( (element.type !== "Trigger") || (element.enabled === false) ) return [];
      const event = String(data.event ?? data.eventType ?? "");
      if ( ((data.kind ?? data.triggerKind) !== "reaction") || !event || !wanted(event) ) return [];
      // A common Action (Retaliation's `commonAction: "opportunity"`: its first melee attack or Unarmed Strike), else
      // the Action it carries (`data.action`: a feature's reaction that is no Action to use by hand, Fanatical Focus's refill),
      // the Item itself or the Action it names. `eachAction` (a predicate over each Action's `actionTags` and the Action
      // itself, `action.targeting.count`): one option for every usable Action Item of its creature that matches (War Caster's
      // one-action spells at one creature), each its own trigger.
      const actionId = (data.reaction as Data | undefined)?.actionId;
      const named = actionId ? items.find(entry => (entry.type === "action") && (entry.system?.definition?.id === actionId)) : undefined;
      // An Action Item whose Trigger names another Action of its creature answers with that one (Reflexive Antennae: its
      // Antennae attack), as its Item and at its Item's costs; naming none or itself, it is its own Action.
      const answers = !data.eachAction && !data.commonAction && !data.action && (item.type === "action") && Boolean(named) && (named !== item);
      const actionItems = data.eachAction ? items.filter(entry => (entry !== item) && (entry.type === "action") && usable(entry))
        : [data.commonAction ? common(actor, String(data.commonAction), {localize, meets: requiresMet})
          : data.action ? {id: item.id, type: "action", system: {active: true, definition: (carriedAction as (action: unknown, owner: unknown) => {id?: string})(data.action, item)},
            // Its Item's setting (Never on Superior Hunter's Defense).
            flags: {wildpath: {reactionPolicy: policyOf(item)}}}
          : (item.type === "action") && !answers ? item : named];
      const carrying = answers ? definitionFor(item) : null;
      // Not while the answering Action's own Item could not be used (inactive, its gear unequipped).
      if ( answers && (!carrying?.ok || !usable(named!)) ) return [];
      return actionItems.flatMap(actionItem => {
        const definition = actionItem ? definitionFor(actionItem, {actor}) : null;
        if ( !definition?.ok || !definition.definition ) return [];
        // A target count its creature's level decides is read as it is now (Eldritch Blast: one beam below 5th level).
        const targeting = definition.definition.targeting as Data | undefined;
        const count = (targeting?.count && (typeof targeting.count === "object"))
          ? (evaluateValueExpression as unknown as (expression: unknown, context: Data) => {value?: number})(targeting.count,
            {actor, actorSystem: actor.system}).value : targeting?.count;
        if ( data.eachAction && !(evaluatePredicate as (predicate: unknown, context: Data) => {ok: boolean})(data.eachAction,
          {tags: (actionTags as (definition: unknown) => string[])(definition.definition),
            action: targeting ? {...definition.definition, targeting: {...targeting, count}} : definition.definition}).ok ) return [];
        // Its Action only while it could be used at all (`requires`: Telekinesis (Again) only while its Telekinesis runs,
        // Sword of Wounding's save only through its working binding), and an answering Item's own too.
        if ( !requiresMet(definition.definition) || (answers && !requiresMet(carrying!.definition!)) ) return [];
        // Offered under its feature's name: "War Caster (Fire Bolt)".
        if ( data.eachAction ) definition.definition = {...definition.definition,
          label: `${shownName(item as never)} (${String(definition.definition.label ?? (actionItem as {name?: string}).name ?? "")})`};
        // The answering Action as another Action uses it (usedDefinition: its economy free, a limited pool's charge kept),
        // paid with its carrying Item's costs beside that charge, each way to pay with each of the carrying Item's, and
        // offered under both names: "Reflexive Antennae (Antennae)".
        if ( answers ) {
          const used = usedDefinition(definition.definition, {}) as Data;
          const ways = (costs: unknown) => ((costs as {anyOf?: unknown[][]} | undefined)?.anyOf
            ?? [(costs as {allOf?: unknown[]} | undefined)?.allOf ?? []]);
          const joined = ways(used.costs).flatMap(kept => ways(carrying!.definition!.costs).map(own => [...kept, ...own]));
          definition.definition = {...used, costs: (joined.length === 1) ? {allOf: joined[0]} : {anyOf: joined},
            label: `${shownName(item as never)} (${String(definition.definition.label ?? (actionItem as {name?: string}).name ?? "")})`};
        }
        // Its Action paid otherwise (`replaceCost: {from, to}`, as the `replace-cost` configuration effect): War Caster's
        // one-action spell cast with the Reaction instead. The spell's slot is still its own configuration's.
        if ( data.replaceCost ) definition.definition = (withReplacedCosts as (definition: unknown, swap: unknown) => Data)(definition.definition, data.replaceCost);
        // What its Action does to the Action it answers for this Trigger alone (`rider`: Shield takes a Magic Missile's damage away).
        if ( data.rider ) definition.definition = {...definition.definition, rider: {...(definition.definition.rider as Data | undefined), ...(data.rider as Data)}};
        // Offered under its Item's name: "Retaliation (Dagger)", not "Opportunity Attack (Dagger)".
        if ( data.commonAction ) definition.definition = {...definition.definition,
          label: String((actionItem as {name?: string}).name ?? "")
            .replace(localize("WILDPATH.COMMON.OpportunityAttack"), shownName(item as never))};
        // A common Action a feature gives as part of something else costs nothing of its own (Grappler's Punch and Grab: the
        // Grapple a hit brings, beside its damage).
        if ( data.commonAction && data.free ) definition.definition = {...definition.definition, costs: {allOf: []}};
        // Only one made as an Opportunity Attack (`opportunity`: Sentinel's) says it is one; Retaliation's melee attack doesn't.
        if ( data.commonAction && (data.opportunity !== true) ) definition.definition = {...definition.definition,
          tags: ((definition.definition.tags as string[] | undefined) ?? []).filter(tag => tag !== "opportunity")};
        definition.definition = whereOffered(definition.definition);
        // A reaction set to "Never" is not offered; one set to "Always" is used without asking (its Trigger's own, else its Item's setting).
        const policy = String(data.policy ?? policyOf((data.commonAction || data.eachAction || answers) ? item : actionItem!));
        if ( policy === "never" ) return [];
        // Only while its creature has a status (Brutal Strike: Reckless Attack's "reckless").
        if ( data.whileStatus && !actor.statuses?.has(String(data.whileStatus)) ) return [];
        // Only on its creature's own turn in combat (`ownTurn`: "on each of your turns", Divine Fury), so not on an
        // Opportunity Attack's hit on another creature's turn. Outside combat, any time.
        const fight = data.ownTurn ? fightOf(actor) as {combatant?: {tokenId?: string | null} | null} | null : null;
        if ( fight && (fight.combatant?.tokenId !== token.id) ) return [];
        // Only while its creature has a feature (Improved Blessed Strikes' heal: its Potent Spellcasting option), as `hasFeature`,
        // or any one of a list (Giants' Bane: a Belt of Giant Strength or Gauntlets of Ogre Power); an Item that needs
        // attunement counts only when attuned, and an Action it brought only while it does.
        const features = [data.whileFeature].flat();
        if ( data.whileFeature && !features.some(hasFeature => (evaluatePredicate as (predicate: unknown, context: Data) => {ok: boolean})(
          {hasFeature}, {actor}).ok) ) return [];
        // Not one its rules forbid it (`Forbid`: a Silenced wizard's Shield, a Spell Taxed caster's spells).
        if ( actor.forbiddingRule?.(definition.definition) ) return [];
        // Once a turn (Stunning Strike): not offered again this combat turn; its use records it (`metadata.once`).
        // Options sharing a key (`onceKey`: Cunning Strike's three) are one use between them. A key with no `once` only
        // lets its options be taken one after another in the same window, up to `uses` (Rend Mind's free and paid uses on one
        // hit), and records nothing (no turn).
        const once = (data.once === "turn") ? onceThisTurn(actor, String(data.onceKey ?? `${item.id}-${String(element.id ?? "trigger")}`))
          : (data.onceKey ? {key: String(data.onceKey).replace(/\./g, "_"), turn: null, used: false} : null);
        if ( once?.used ) return [];
        // `asOpportunity`: offered exactly when its creature's Opportunity Attack could be (a hostile creature's own movement
        // out of its reach, not under Disengage nor in a mode the mover avoids them in), its own predicate beside that; and
        // only while the mover, where it starts the step, is within its own Action's range (a touch spell from a glaive's reach).
        const limit = ((data.asOpportunity === true) && scene) ? rangeFields(definition.definition, scene) : null;
        const opportunity = (data.asOpportunity === true) ? (limit === null ? opportunityPredicate(avoided)
          : {all: [opportunityPredicate(avoided), {atMost: {path: "event.data.relations.{self}.before", value: limit}}]}) : null;
        // A reaction picking a creature around it is offered only while one qualifies (Q47: `redirectable.<key>`, worked out
        // when read by redirectTokens, with the exclusions its pick uses).
        const spec = pickAround(definition.definition);
        const gate = spec ? {key: `${token.id}-${item.id}-${String(element.id ?? "trigger")}${data.eachAction ? `-${actionItem!.id}` : ""}`
          .replace(/\./g, "_"), spec} : null;
        // A `related` part (its creature's summoner) and one on its creature itself (`hasCondition`) judged now: the event's
        // context does not name its creature. `predicate` is a Trigger's condition here as on an automation's.
        const ownPredicate = (bindOwn as (predicate: unknown, context: Data) => Data | null)(
          (bindRelated as (predicate: unknown, context: Data) => Data | null)(
            data.triggerPredicate ?? data.eventPredicate ?? data.predicate ?? null, {actor, owner: item}),
          {actor, actorSystem: actor.system, conditions: [...(actor.statuses ?? [])]});
        // `besideOpportunity`: offered when the mover enters its own Action's reach (Reactive Strike's glaive watches 10 ft
        // where its dagger Opportunity Attack watches 5), judged on the step's distances, not the shared observer's reach.
        const own = ((data.besideOpportunity === true) && scene) ? reachFields(definition.definition, scene) : null;
        const entering = (own === null) ? null : {all: [{not: {atMost: {path: "event.data.relations.{self}.before", value: own}}},
          {atMost: {path: "event.data.relations.{self}.after", value: own}}]};
        const gated = entering ? (ownPredicate ? {all: [entering, ownPredicate]} : entering) : ownPredicate;
        const predicate = opportunity ? (gated ? {all: [opportunity, gated]} : opportunity) : gated;
        const trigger = reactionTrigger({
          id: `reaction:${token.id}:${item.id}:${String(element.id ?? "trigger")}${data.eachAction ? `:${actionItem!.id}` : ""}`,
          event,
          // Damage dice are rolled again (`rider.rerollDamage`) before the damage is dealt, so never offered once it is.
          match: bindMatch({...((data.match as Data | undefined) ?? {phase: "interrupt"}),
            ...(((definition.definition.rider as Data | undefined)?.rerollDamage && (event === "damage.applied")) ? {phase: "before"} : {})}, token.id, itemId),
          actorId: actor.uuid,
          tokenId: token.id,
          action: definition.definition,
          actionId: definition.definition.id ?? null,
          // Offered only when its Action's own costs can be paid (a Reaction, or none for a Divine Smite).
          cost: definition.definition.costs ?? null,
          // A reaction to its own Action comes after its targets' (a Parry may turn the hit into a miss first).
          ...(((data.match as Data | undefined)?.sourceTokenId === "{self}") ? {priority: 200} : {}),
          predicate: bindSelf(gate ? {all: [...(predicate ? [predicate] : []), {equals: {path: `redirectable.${gate.key}`, value: true}}]}
            : predicate, token.id),
          ...(policy !== "matters" ? {metadata: {reactionPolicy: policy}} : {}),
          // `uses`: how many of the options sharing its key its creature may take in one window (Improved Cunning Strike: 2).
          ...(once ? {payload: {once: {key: once.key, turn: once.turn, uses: usesOf(data.uses, actor)}}} : {})
        });
        return [{trigger, event, definition: definition.definition, data, ...(gate ? {gate: {...gate, token}} : {})}];
      });
    });
  });
}

/**
 * `token`'s reactions to its own Action (`sourceTokenId: "{self}"`), to one on itself, and to another creature's
 * (`notSourceTokenId: "{self}"`), which its own Action never is but a reaction to it can be. One marked `onlyWithoutOtherSlotSpell` (Paladin's
 * Smite's 2014 Divine Smite) is offered only while its creature has cast no spell with a slot this combat turn other
 * than a `smite` (`flags.wildpath.slotSpellTurn`, recordSlotSpell). Its creature's other `smite` reactions (the 2024
 * spell) are offered beside it, as options.
 */
function ownActionReactions(token: TokenLike, wanted: (event: string) => boolean) {
  const own = tokenReactions(token, {wanted}).filter(entry => [(entry.trigger.event as Data | undefined)?.sourceTokenId,
    (entry.trigger.event as Data | undefined)?.targetTokenId, (entry.trigger.event as Data | undefined)?.notSourceTokenId].includes(token.id));
  const turn = combatTurnKey(token.actor);
  const casting = (turn !== null) && (token.actor?.flags?.wildpath?.slotSpellTurn === turn);
  const free = own.filter(entry => entry.data.onlyWithoutOtherSlotSpell === true);
  return (casting && free.length) ? own.filter(entry => !free.includes(entry)) : own;
}

/**
 * A once-a-turn reaction's record key and the combat turn, and whether it was used this turn
 * (`flags.wildpath.onceUsed.<key>`, as a once-a-turn ExtraDamage). Outside combat it is never used up.
 */
function onceThisTurn(actor: ActorLike, id: string) {
  const turn = combatTurnKey(actor);
  const key = id.replace(/\./g, "_");
  return {key, turn, used: (turn !== null) && (actor.flags?.wildpath?.onceUsed?.[key] === turn)};
}

/** A Trigger's `uses`, a number or a ValueExpression for its creature (a table by class level), at least 1. */
function usesOf(uses: unknown, actor: ActorLike) {
  if ( uses == null ) return 1;
  const value = (typeof uses === "object")
    ? (evaluateValueExpression as unknown as (expression: unknown, context: Data) => {ok: boolean; value?: number})(uses,
      {actor, actorSystem: actor.system}).value
    : Number(uses);
  return Math.max(Math.trunc(Number(value) || 1), 1);
}

/**
 * Whether any Item of `token`'s creature has a reaction to movement, active or not; one offered beside its Opportunity
 * Attack (`asOpportunity`, or `besideOpportunity`: Reactive Strike's attack on a creature entering its reach) does not count.
 */
function ownsMovementReaction(token: TokenLike) {
  return [...(token.actor?.items ?? [])].some(item => (item.system?.ruleElements ?? []).some(element => (element.type === "Trigger")
    && ((element.data as Data | undefined)?.kind === "reaction") && ((element.data as Data | undefined)?.event === MOVEMENT_EVENT)
    && ((element.data as Data | undefined)?.asOpportunity !== true) && ((element.data as Data | undefined)?.besideOpportunity !== true)));
}

/** The movement a mover provokes nothing by: these modes (Flyby's flight), and the first `steps` of each move. */
interface Avoided {readonly movementModes?: readonly string[]; readonly steps?: number}

/** An Opportunity Attack's trigger, never against `avoided` movement. */
function opportunityPredicate({movementModes = [], steps = 0}: Avoided) {
  return {all: [...OPPORTUNITY_PREDICATE.all,
    ...(movementModes.length ? [{not: {oneOf: {path: "event.data.movementMode", values: [...movementModes]}}}] : []),
    ...(steps ? [{not: {atMost: {path: "event.data.transitionIndex", value: steps - 1}}}] : [])]};
}

/** The common Opportunity Attack Action of `token`'s creature and that Action, or null. */
function opportunityDefinition(token: TokenLike) {
  const action = common(token.actor, "opportunity", {localize, meets: requiresChecker(token)});
  const definition = action ? definitionFor(action) : null;
  return action && definition?.ok && definition.definition ? {action, definition: definition.definition} : null;
}

/** The common Opportunity Attack (`found`) of `token`'s creature, unless it is set to Never; never against `avoided` movement. */
function opportunityAttack(token: TokenLike, found: ReturnType<typeof opportunityDefinition>, avoided: Avoided = {}) {
  const policy = found ? policyOf(found.action) : "never";
  if ( !found || (policy === "never") ) return [];
  const definition = whereOffered(found.definition);
  const trigger = reactionTrigger({
    id: `reaction:${token.id}:common-opportunity`,
    event: MOVEMENT_EVENT,
    match: {phase: "interrupt"},
    actorId: token.actor!.uuid,
    tokenId: token.id,
    action: definition,
    actionId: definition.id ?? null,
    predicate: bindSelf(opportunityPredicate(avoided), token.id),
    ...(policy !== "matters" ? {metadata: {reactionPolicy: policy}} : {})
  });
  return [{trigger, event: MOVEMENT_EVENT, definition, data: {asOpportunity: true} as Data}];
}

/** Reach in grid fields from the reaction Action's reach range (5 ft by default). */
/**
 * The farthest its Action reaches, in whole grid fields, as the pipeline's range stage measures it (touch or reach: its
 * distance; ranged: its long range, else normal); null for any other range (no limit here).
 */
function rangeFields(definition: Data, scene: SceneLike) {
  type Distance = {value?: number} | undefined;
  const range = (definition.range ?? {}) as {type?: string; distance?: Distance; normal?: Distance; long?: Distance};
  const feet = ["touch", "reach"].includes(range.type ?? "") ? ((range.distance ?? range.normal)?.value ?? 5)
    : (range.type === "ranged") ? (range.long ?? range.normal ?? range.distance)?.value : null;
  return Number.isFinite(feet) ? feetToFields(feet, scene.grid?.distance) : null;
}

function reachFields(definition: Data, scene: SceneLike) {
  const range = (definition.range ?? {}) as {type?: string; distance?: {value?: number}};
  const feet = (range.type === "reach") && Number.isFinite(range.distance?.value) ? range.distance!.value! : 5;
  return feetToFields(feet, scene.grid?.distance);
}

interface Relation {hostile: boolean; distance: number | null; sees: boolean; undeceived?: boolean; controlledBy?: boolean; self: boolean;
  largerBy: number; movedToward: number}

/**
 * Each Token's relation to `event`'s source, by Token id, worked out when a predicate reads it (`toSource.<id>`):
 * `self` (only with `includeSource` ever true), `hostile` (tokensHostile, with an Action's own `turns`), `distance` in feet between their spaces, and `sees`: it sees the source (tokenSees: Blinded,
 * Invisible, light, and a wall blocking sight hiding it entirely), and `controlledBy`: the source's creature is one of
 * its creature's controllers (`system.companion.controllers`: a Shield Guardian's amulet wearer), `largerBy`: how many
 * sizes the source is larger than it (negative when smaller, 0 the same; "no more than one size larger than you" is
 * `atMost` 1), and `movedToward`: the feet it has moved straight toward the source this turn (movedToward). Nothing for an event
 * without a source Token on the Scene, so a predicate reading it fails (no "creature you can see").
 */
export function relationsToSource(scene: SceneLike, event: Data | undefined, {includeSource=false, turns=[]}:
  {includeSource?: boolean; turns?: readonly HostileTurn[]} = {}):
  Record<string, Relation> {
  const sourceId = ((event?.source as Data | undefined)?.tokenId ?? event?.tokenId) as string | undefined;
  const tokens = [...(scene.tokens ?? [])];
  const source = sourceId ? tokens.find(token => token.id === sourceId) : null;
  const relations: Record<string, Relation> = {};
  if ( !source?.actor ) return relations;
  if ( includeSource ) relations[source.id] = {hostile: false, distance: 0, sees: true, self: true, largerBy: 0, movedToward: 0};
  const grid = createFoundryV14TacticalGridAdapter({scene: scene as never}) as {tokenToSpace(token: unknown): {ok: boolean; footprint?: unknown}};
  const footprintOf = (token: TokenLike) => { const result = grid.tokenToSpace(token); return result.ok ? result.footprint : null; };
  const from = footprintOf(source);
  const sizeOf = (token: TokenLike) => (CREATURE_SIZE_ORDER as readonly string[]).indexOf((foundryTokenCreatureSize as (token: unknown) => string)(token));
  const fieldDistance = Number(scene.grid?.distance) || 5;
  for ( const token of tokens ) {
    if ( !token.actor || (token.id === source.id) ) continue;
    let memo: Relation | null = null;
    Object.defineProperty(relations, token.id, {enumerable: true, get() {
      if ( memo ) return memo;
      const to = footprintOf(token);
      const distance = (from && to) ? feetApart(from as never, to as never, fieldDistance) : null;
      const sees = tokenSees(scene, token, source, {distance});
      // The source is not fooled by an illusion around this one (Mirror Image): Blinded, or its Blindsight or Truesight reach it.
      memo = {self: false, hostile: tokensHostile(token, source, null, turns), distance, sees, undeceived: piercesIllusion(source.actor as never, {distance, observed: token.actor as never}),
        controlledBy: ((token.actor!.system as {companion?: {controllers?: string[]}} | undefined)?.companion?.controllers ?? []).includes(source.actor!.uuid),
        largerBy: sizeOf(source) - sizeOf(token), movedToward: movedToward(token as never, source as never)};
      return memo;
    }});
  }
  return relations;
}

/**
 * Each Token's distance in feet to where `event`'s Action placed its area (`toArea.<id>.distance`, wave E B14: a Robe of
 * Eyes' "a Daylight spell cast within 5 feet of the robe"): from its space to the field holding the area's origin, its
 * first point (a radial area's centre), the nearest of the fields meeting there when that point is a grid corner. Worked
 * out when a predicate reads it; nothing for an Action with no area, so a predicate reading it fails.
 */
export function relationsToArea(scene: SceneLike, event: Data | undefined): Record<string, {distance: number | null}> {
  const origin = ((event?.data as Data | undefined)?.areaPoints as Array<{x: number; y: number}> | undefined)?.[0];
  const relations: Record<string, {distance: number | null}> = {};
  if ( !origin ) return relations;
  const grid = createFoundryV14TacticalGridAdapter({scene: scene as never}) as {tokenToFootprint(token: unknown): {ok: boolean; footprint?: unknown};
    pointToField(point: {x: number; y: number}): {ok: boolean; topology?: string; field?: unknown}};
  const fields = [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([dx, dy]) => grid.pointToField({x: origin.x + dx!, y: origin.y + dy!}))
    .filter(result => result.ok).map(result => ({topology: result.topology, fields: [result.field]}));
  const fieldDistance = Number(scene.grid?.distance) || 5;
  for ( const token of scene.tokens ?? [] ) {
    if ( !token.actor ) continue;
    let memo: {distance: number | null} | null = null;
    Object.defineProperty(relations, token.id, {enumerable: true, get() {
      if ( memo ) return memo;
      const own = grid.tokenToFootprint(token);
      const apart = own.ok ? fields.map(to => (footprintDistance as unknown as (a: unknown, b: unknown) => number)(own.footprint, to))
        .filter(Number.isFinite) : [];
      memo = {distance: apart.length ? fieldsToFeet(Math.min(...apart), fieldDistance) : null};
      return memo;
    }});
  }
  return relations;
}

/**
 * A pick's limits on the creatures around it (redirectChoice's spec: `rider.redirectDamage`, `retarget`, `targetChoice`),
 * as redirectTokens reads them; `aroundTarget`: around the creature its reaction acts on (a retarget's).
 */
export interface RedirectSpec {to?: string; around?: string; aroundTarget?: boolean; range?: number | undefined; exclude?: string[]; notHostile?: boolean;
  notAllied?: boolean; eligible?: unknown; includeSelf?: boolean; tokenIds?: string[]}

/**
 * The creatures on `scene` a reaction may pick (Cloud Rune, Redirect Attack, Superior Hunter's Prey): those within `range`
 * feet of the Token `around`, by the distance between their spaces, other than it and `exclude`, never a Token the GM hides
 * (its player mustn't learn of it, even by name) or a dead creature; with `notHostile`, none hostile to its own creature
 * `viewer` (`around` when not given; tokensHostile with an Action's own `turns`: "an ally", a neutral creature counting
 * until it turns hostile); with `notAllied`, none of its allies (alliedTokens, by disposition: a used Action's "pick", Q148
 * default); with `eligible`, only those its predicate admits (ineligibleTarget, `viewer` as its source: "a
 * Small or Medium ally" is `{oneOf: {path: "size", values: [...]}}`, "that you can see" `seenBySource`). The runtime's
 * redirectCandidates and a pick's offer gate (`redirectable`) both read it, so the prompt and the pick agree.
 */
export function redirectTokens(scene: SceneLike | null | undefined, {around, viewer=null, range=5, exclude=[], notHostile=false,
  notAllied=false, eligible=null, turns=[]}: {around?: string | null; viewer?: string | null; range?: number; exclude?: readonly string[];
  notHostile?: boolean; notAllied?: boolean; eligible?: unknown; turns?: readonly HostileTurn[]} = {}): TokenLike[] {
  const tokens = [...(scene?.tokens ?? [])];
  const from = around ? tokens.find(token => token.id === around) ?? null : null;
  if ( !scene || !from ) return [];
  const own = (viewer ? tokens.find(token => token.id === viewer) : null) ?? from;
  const grid = createFoundryV14TacticalGridAdapter({scene: scene as never}) as {tokenToSpace(token: unknown): {ok: boolean; footprint?: unknown}};
  const footprintOf = (token: TokenLike) => { const result = grid.tokenToSpace(token); return result.ok ? result.footprint : null; };
  const origin = footprintOf(from);
  const within = (token: TokenLike) => { const to = origin ? footprintOf(token) : null;
    return !!to && (feetApart(origin as never, to as never, scene.grid?.distance) <= Number(range)); };
  return tokens.filter(token => token.actor && (token.id !== from.id) && !exclude.includes(token.id) && (token.hidden !== true)
    && !deadCreature(token.actor as never) && !(notHostile && tokensHostile(own, token, null, turns))
    && !(notAllied && alliedTokens(own as never, token as never)) && within(token)
    && !ineligibleTarget(eligible, token as never, own as never));
}

/**
 * What a reaction picks from the creatures around it (redirectChoice), when it needs one there to be offered: a redirect
 * to a creature it chooses (not its own, nor given Tokens), a retarget, or a reaction's target among creatures in range
 * (not with itself among them). Null otherwise.
 */
const pickAround = (definition: Data): RedirectSpec | null => {
  const redirect = (definition.rider as {redirectDamage?: RedirectSpec} | undefined)?.redirectDamage;
  if ( redirect ) return ((redirect.to !== "self") && !redirect.tokenIds && !redirect.includeSelf) ? redirect : null;
  const retarget = definition.retarget as RedirectSpec | undefined;
  if ( retarget ) return {range: retarget.range, eligible: retarget.eligible, aroundTarget: true};
  const choice = definition.targetChoice as (RedirectSpec & {from?: string}) | undefined;
  return ((choice?.from === "creatures") && !choice.includeSelf) ? {range: choice.range, eligible: (pickEligible as (definition: unknown) => unknown)(definition), exclude: [],
    notAllied: choice.notAllied === true} : null;
};

/** Replace `{self}` in predicate `path`s with this reactor's observer id. */
export function bindSelf(predicate: unknown, observerId: string): unknown {
  if ( Array.isArray(predicate) ) return predicate.map(entry => bindSelf(entry, observerId));
  if ( !predicate || (typeof predicate !== "object") ) return predicate;
  return Object.fromEntries(Object.entries(predicate).map(([key, value]) => [key,
    (key === "path") && (typeof value === "string") ? value.replaceAll("{self}", observerId) : bindSelf(value, observerId)]));
}

/** Replace a `match` value of exactly `{self}` with this reactor's Token id, and `{item}` in its listed tags with `itemId`. */
function bindMatch(match: Data, tokenId: string, itemId: string): Data {
  return Object.fromEntries(Object.entries(match).map(([key, value]) => [key, value === "{self}" ? tokenId
    : Array.isArray(value) ? value.map(tag => ((typeof tag === "string") ? tag.replaceAll("{item}", itemId) : tag)) : value]));
}

function defaultResolve(uuid: unknown): unknown {
  const fromUuidSync = (globalThis as {fromUuidSync?: (uuid: string) => unknown}).fromUuidSync;
  return (typeof uuid === "string") && uuid && fromUuidSync ? fromUuidSync(uuid) : null;
}
