import type {ResolutionState, TokenGridFootprint, ActionDefinition} from "../types/contracts.js";
import {createFoundryV14TacticalGridAdapter} from "./foundry-v14-tactical-grid-adapter.mjs";
import {foundryActorSystemSnapshot} from "./foundry-v14-actor-system-adapter.mjs";
import {createActionResolutionState, createActionReactionChildState, usedUp} from "../resolvers/action-pipeline-resolver.mjs";
import {reactionTargetTokenId} from "../resolvers/reaction-resolver.mjs";
import {actionCombatStatistics, attackAbility, attackForcedOutcome, attackRollModeSources, attackTags, damageMultiplier, dropVerdict, ignoredDefenses, slotRecallFor} from "../helpers/combat-statistics.mjs";
import {type HitDieOutcomes, hitDieContext} from "../helpers/spellcasting.mjs";
import {feetApart} from "../helpers/grid-footprints.mjs";
import {combatTurnKey} from "../helpers/combat.mjs";
import {closeCombatContext, longRangeContext, underwaterContext} from "./foundry-v14-senses.mjs";
import {economyResourcesFromActorResources} from "../helpers/action-economy.mjs";
import {createAutomationEvent} from "../helpers/automation-events.mjs";
import {ownCharacterFirst} from "../helpers/related-creatures.mjs";
import {publicName, tokenRef} from "../helpers/entity-refs.mjs";
import {movementTransitionRelations} from "../helpers/movement-transition.mjs";
import {zeroHpAgainst} from "./foundry-v14-zero-hp.mjs";
import {combineRollModes} from "../helpers/rolls.mjs";
import {hostileTurns, tokensHostile} from "./foundry-v14-hostility.mjs";
import {type ActsFrom, type OriginToken, actingOrigins, actingSight, standingFrom} from "./foundry-v14-acting-origin.mjs";
import {addConcentrationHolders, attackFacts, attackRecord, damageRecord, concentrationOffer, effectDcBonuses, foundryConcentrationContext, ownRollInput, reducedToZeroFor, rerollPayers,
  withActorDefense} from "../resolvers/foundry-multiplayer-runtime.mjs";

type Data = Record<string, unknown>;
type GridAdapter = ReturnType<typeof createFoundryV14TacticalGridAdapter>;
export interface User {id: string; isGM?: boolean; active?: boolean}
export interface Actor {id: string; uuid: string; system: Data; toObject(source: boolean): Data; testUserPermission(user: User, level: string): boolean;
  items?: Iterable<{id?: string; type?: string; system?: {active?: boolean; definition?: {id?: string}}}>}
export interface Token {id: string; uuid: string; actor: Actor; parent: object; disposition?: number; name?: string; hidden?: boolean;
  toObject(source: boolean): Data;
  testUserPermission(user: User, level: string): boolean}
export interface Scene {tokens: {get(id: string): Token | undefined}}
/** `from`: that Token as if it stood in another creature's space, when it watches from there. */
export interface Observer {id: string; token: Token; from?: Token; reachFields: number; context?: Data}
export interface MovementReactionGame {
  user: User;
  users: {get(id: string): User | undefined; values(): IterableIterator<User>; activeGM?: User | null};
}
interface ChildContext {
  parentState: ResolutionState; baseChildState: ResolutionState;
  /** The services it runs with: its commit finds the Actors it reaches in `targetActors`. */
  services?: {targetActors?: Record<string, unknown> | null};
  candidate: {reactor: {actorId: string; tokenId?: string}; actionDefinition?: ActionDefinition; action?: ActionDefinition;
    selectedPaymentOption?: {id: string}; event?: {source?: {tokenId?: string | null} | null}};
}
interface SuppliedServices {reactions?: Data; movement?: {observers?: readonly Observer[]}; [key: string]: unknown}
interface Trigger {event?: {type?: string}; owner?: {tokenId?: string | null}}
/** The runtime's save preparation for a reaction's savers (preparedSaveInput): its save input, or null. */
export type PrepareSave = (args: {definition: ActionDefinition; actor: Actor; item: unknown; sourceToken: Token;
  savers: Array<{actor: Actor; token: Token}>; register?: ((payer: {uuid: string}) => void) | null; game?: MovementReactionGame}) => Data | null;

const PROPOSED_EVENT = "movement.transition-proposed";

const DISPOSITIONS: Record<string, string> = {"-1": "hostile", "0": "neutral", "1": "friendly", "-2": "secret"};

/**
 * Actor documents and controllers for every creature a reaction may involve, and live resource snapshots.
 * Each Actor is keyed by uuid and by its Tokens' refs; a base Actor id shared by several unlinked Tokens is
 * ambiguous and omitted, so reaction definitions name synthetic Actors by uuid. `casting` is spending a spell slot on a
 * spell not yet paid for, which counts as its slot this turn (slotTurnOf).
 */
function reactionParticipants(game: MovementReactionGame, tokens: readonly Token[], casting: Actor | null = null) {
  const actors = [...new Set(tokens.map(t => t.actor))];
  const actorDocuments = Object.fromEntries(actors.flatMap(a => {
    const aliases: Array<[string, Actor]> = [[a.uuid, a]];
    if (actors.filter(other => other.id === a.id).length === 1) aliases.push([a.id,a],[`actor:${a.id}`,a]);
    return aliases;
  }));
  for (const t of tokens) {
    // Its Scene's token ref too, as a resolution names its targets (a Legendary Resistance choice's saver).
    const sceneId = (t.parent as {id?: string} | null)?.id ?? null;
    const scoped = sceneId ? [(tokenRef as unknown as (id: string, options: {sceneId: string}) => string)(t.id, {sceneId})] : [];
    for (const ref of [t.uuid, `uuid:${t.uuid}`, `token:${t.id}`, ...scoped]) actorDocuments[ref] = t.actor;
  }
  const controllers = Object.fromEntries(Object.entries(actorDocuments).map(([key, value]) =>
    [key, [...game.users.values()].filter(user => user.active && !user.isGM && value.testUserPermission(user, "OWNER")).sort(ownCharacterFirst(value)).map(user => user.id)]));
  for (const ids of Object.values(controllers)) if (!ids.length) ids.push(game.user.id);
  const resourcesByActor = () => {
    const snapshots = new Map(actors.map(value => {
      const system = foundryActorSystemSnapshot(value);
      return [value, economyResourcesFromActorResources(system, (value === casting) && system.slotTurn ? {spent: true} : undefined)];
    }));
    return Object.fromEntries(Object.entries(actorDocuments).map(([key, value]) => [key, snapshots.get(value)]));
  };
  return {actorDocuments, controllers, resourcesByActor};
}

/** An error that fails the chosen reaction alone, its chooser told why (createReactionChildResolution). */
const impossible = (code: string, message: string) => Object.assign(new Error(message), {code, impossible: true});

/** The Action Item a reaction uses, by its definition's id: of two copies (two Longswords) the one in use, as the provider offers it. */
function actionItemOf(reactor: Token, id: unknown) {
  const copies = [...(reactor.actor.items ?? [])].filter(entry => (entry.type === "action") && (entry.system?.definition?.id === id));
  return copies.find(entry => entry.system?.active !== false) ?? copies[0] ?? null;
}

function reactorFor(candidate: ChildContext["candidate"], tokens: readonly Token[]) {
  const matches = tokens.filter(t => candidate.reactor.tokenId ? t.id === candidate.reactor.tokenId
    : [t.actor.id, t.actor.uuid].includes(candidate.reactor.actorId));
  if (matches.length !== 1) throw new Error("Reaction must resolve to exactly one reacting Token.");
  return matches[0]!;
}

/**
 * The reaction Action's child state: `reactor` acts on one target creature, standing on `targetFootprint`.
 * `measured`: `reactor` as if in the space it reacts from (standingFrom), whose footprint `sourceFootprint` is.
 * The reacting Action's own modifiers count for its attack (its Item is found on the reactor by definition id).
 */
function reactionChildState({args, game, reactor, measured=reactor, target, targetFootprint, sourceFootprint, sceneContext, prepareSave, savers=[]}: {
  measured?: Token;
  args: ChildContext; game: MovementReactionGame; reactor: Token; target: Token; targetFootprint: Data; sourceFootprint: unknown;
  sceneContext: {grid: {distance: number}}; prepareSave?: PrepareSave | undefined; savers?: readonly Token[];
}) {
  let definition = args.candidate.actionDefinition ?? args.candidate.action;
  if (!definition) throw new Error("A reaction requires an ActionDefinition.");
  const underwater = underwaterContext(measured as never, definition as never);
  // Beyond its normal range an underwater weapon can't hit, so its range check refuses that.
  if (underwater.weaponUnderwater && definition.range?.long) definition = {...definition, range: {...definition.range, long: null}} as typeof definition;
  const actor = target.actor;
  const defenseKey = definition.attack?.defenseKey ?? "ac";
  const reactionItem = actionItemOf(reactor, definition.id);
  // The same advantage, disadvantage and forced critical hits as any attack: a Prone target within 5 ft, a Paralyzed one.
  const type = definition.attack?.type ?? null;
  const distance = feetApart(sourceFootprint as never, (targetFootprint as {footprint: never}).footprint, sceneContext.grid.distance);
  const attackDefinitionTags = [...((definition as {tags?: readonly string[]}).tags ?? [])];
  const ability = definition.attack ? (attackAbility as unknown as (a: unknown, d: unknown, o: Data) => string | null)(reactor.actor, definition.attack,
    {tags: attackDefinitionTags}) : null;
  // Its tags, as an Action's own attacks see them (its weapon, the weapon's kind, melee or ranged).
  const {tags} = (attackTags as unknown as (a: unknown, d: unknown, o: Data) => {tags: string[]})(reactor.actor, definition, {item: reactionItem, ability});
  const targetEntry = withActorDefense(targetFootprint, actor, defenseKey, target, tags) as Data;
  // shortcut: a reaction's healing bonus by cast level reads the spell's own level; upgrade when its slot is known here.
  const spellLevel = (definition as {metadata?: {spellLevel?: unknown}}).metadata?.spellLevel;
  // What its attack's rules see, as a declared attack's do, its target where it stands (a mover at its step), and its own:
  const footprint = (targetFootprint as {footprint?: Data}).footprint ?? null;
  const facts = attackFacts({type, attacker: reactor.actor, target: actor, attackerToken: reactor, targetToken: target, distance, footprint, game}) as
    {attack: Data & {fromAttacker: Data}};
  if (measured !== reactor) Object.assign(facts.attack, actingSight({attacker: reactor.actor, target: actor, measured: measured as never,
    viewer: (((definition as {actsFrom?: ActsFrom}).actsFrom?.sight === "own") ? reactor : measured) as never, targetToken: target as never}));
  const context = {tags, ...(Number.isFinite(spellLevel) ? {castLevel: spellLevel} : {}), ...facts, attack: {...facts.attack,
    // a ranged one beside an enemy,
    ...closeCombatContext(measured as never, {item: reactionItem, definition, footprints: {[target.id]: footprint}}),
    ...longRangeContext(definition as Parameters<typeof longRangeContext>[0], distance), ...underwater,
    // and whether it is an Opportunity Attack: one answering a creature's move (2024 Escape the Horde gives it
    // Disadvantage), or one a feature makes as one (Sentinel's, tagged "opportunity").
    opportunity: (((args.baseChildState.sourceEvent ?? args.candidate.event) as {type?: string} | null)?.type === PROPOSED_EVENT)
      || attackDefinitionTags.includes("opportunity")}};
  const rollModeSources = definition.attack ? (attackRollModeSources as unknown as (a: unknown, t: unknown, o: Data) => unknown[])(reactor.actor, actor,
    {type, statistic: definition.attack.statistic ?? null, item: reactionItem, ability, context}) : null;
  const rollMode = rollModeSources ? combineRollModes(rollModeSources as never) : null;
  const attackContext = {...context, attack: {...context.attack, rollMode}};
  const criticalBy = {type, context, attacker: reactor.actor, definition, item: reactionItem};
  const forced = definition.attack ? (attackForcedOutcome as unknown as (t: unknown, o: Data) => string | null)(actor, criticalBy) : null;
  // Its target's own Modifiers on attacks against it (`attacked`), as a declared attack's (foundryAttackBonuses).
  const attackedBonus = definition.attack ? Number((actor as unknown as {getStatistic?(domain: string, options: Data): {totalModifier?: number}})
    .getStatistic?.("attacked", {context, auras: true, tags: [...tags, ...Object.keys(context.attack.fromAttacker).map(id => `from:${id}`)]})?.totalModifier) || 0 : 0;
  // Its damage doubled or halved on this creature (`double`, `half`), and what its creature's rules make of a drop to 0.
  const multiplier = (damageMultiplier as unknown as (a: unknown, d: unknown, o: Data) => number)(reactor.actor, definition,
    {item: reactionItem, contextOf: () => context});
  const verdict = (dropVerdict as unknown as (a: unknown, d: unknown, o: Data) => Data | null)(reactor.actor, definition, {item: reactionItem, contextOf: () => context});
  // The same attack and damage statistics as any Action: an opportunity attack adds the ability modifier and bonuses,
  // and extra damage sees this attack (Sneak Attack on an Opportunity Attack).
  const statistics = actionCombatStatistics(reactor.actor, definition, {item: reactionItem,
    turn: combatTurnKey(reactor.actor), context: attackContext, target: actor});
  // Its Modifiers only make up `modifierTotal`; the rest goes with it as on a declared attack (its critical range, its weapon
  // and working bindings, which its attack events carry).
  const {modifiers: _modifiers, ...attackStatistics} = (statistics.attack ?? {}) as Data;
  const damageParts = (damageRecord as unknown as (a: unknown, t: unknown, s: unknown) => Data)(reactor.actor, reactor, (statistics as Data).damageStatistic);
  const ignored = (ignoredDefenses as unknown as (a: unknown, o: Data) => Data | null)(reactor.actor, {tags: attackDefinitionTags, attack: definition.attack, context,
    item: reactionItem});
  const targetSystem = foundryActorSystemSnapshot(actor);
  const profile = (actor as {getDamageProfile?(options?: {token?: unknown}): Data | null}).getDamageProfile?.({token: target}) ?? null;
  const targetKeys = [actor.id, actor.uuid, `actor:${actor.id}`];
  const base = args.baseChildState;
  // A once-a-turn reaction (Stunning Strike) records its use when it pays (`metadata.once`).
  const once = (args.candidate as {payload?: {once?: Data}}).payload?.once;
  // What the Action it answers used up already is offered to nobody here.
  const spent = usedUp(args.parentState) as string[];
  const targetRef = {id: actor.id, actorId: actor.id, actorRef: actor.uuid, tokenId: target.id, defense: targetEntry.defense, ...publicName(target)};
  // A creature its rules leave untouched by this reaction (`Unaffected`; its own on itself excepted) stays targeted, so
  // the reaction is spent, and the pipeline leaves it out of what it does, as for a declared Action.
  const unaffected = (actor !== reactor.actor)
    && !!(actor as {unaffectingRule?(definition: ActionDefinition): unknown}).unaffectingRule?.(definition);
  // Who pays for what is offered in it is committed on beside its targets.
  const payers = args.services?.targetActors as Record<string, unknown> | undefined;
  const register = payers ? (payer: {uuid: string}) => { payers[payer.uuid] ??= payer; } : null;
  // Its save, prepared as an Action's target's is (its bonus, modes, forced outcomes, cover, offers).
  const save = definition.save ? prepareSave?.({definition, actor: reactor.actor, item: reactionItem, sourceToken: reactor,
    savers: savers.map(token => ({actor: token.actor, token})), register, game}) ?? null : null;
  const payersOf = register ? rerollPayers(game, reactor.parent, register) : null;
  // Its own attack roll or check, with the offers a declared Action's has (ownRollInput); nobody asks for its situational
  // rules, as for its save. A creature picked as it runs (`targetChoice.from: "creatures"`) is not known yet.
  const reactorSystem = foundryActorSystemSnapshot(reactor.actor);
  const known = (definition.targetChoice?.from === "creatures") ? [] : [{actor, token: target}];
  const ownRoll: {attack?: Data | null; check?: Data} = register ? (ownRollInput as unknown as (args: Data) => {attack?: Data | null; check?: Data})({definition,
    actor: reactor.actor, actorSystem: reactorSystem, item: reactionItem, sourceToken: reactor, targets: known,
    contestant: (definition.check as {contest?: unknown} | null | undefined)?.contest ? known[0] ?? null : null,
    context: definition.attack ? attackContext : {}, turns: definition.attack ? hostileTurns(reactor as never, [target as never], game as never) : [],
    situations: [], payers: payersOf, register, game}) : {};
  // Its damage makes a concentrating creature's Concentration check as an Action's does (its target, or another it moves
  // to), with that save's offers, and the effects a broken one ends are committed on their holders.
  const concentration = foundryConcentrationContext({game: game as never, scene: reactor.parent as never, sourceToken: reactor as never,
    targetEntries: [{actor: actor as never, hint: {tokenId: target.id, sceneId: (target.parent as {id?: string} | null)?.id ?? null}}] as never,
    ...(register ? {offers: ((saver: unknown, saverToken: unknown) => (concentrationOffer as unknown as (s: unknown, t: unknown, g: unknown, o: Data) => unknown)(saver,
      saverToken, game, {payers: payersOf, register})) as never} : {})});
  if (concentration && args.services?.targetActors) addConcentrationHolders(args.services.targetActors, concentration);
  // What keeps its target up at 0 Hit Points or from an instant death, and its own reward for dropping a hostile creature
  // (Dark One's Blessing on a Hellish Rebuke), as for a declared Action.
  const {zeroHp, deathWard} = zeroHpAgainst(actor as unknown as Data, targetSystem as Data, definition as unknown as Data, payer => { register?.(payer as {uuid: string}); });
  const onReduce = definition.damage?.length ? (reducedToZeroFor as (actor: unknown, system: unknown) => Data | null)(reactor.actor, reactorSystem) : null;
  // Every hostile creature's Token, as its target may still be picked or changed (`targetChoice`, `retarget`).
  const hostileKeys = onReduce ? [...((reactor.parent as {tokens?: Iterable<Token>} | null)?.tokens ?? [])]
    .filter(token => tokensHostile(reactor as never, token as never, game as never)).map(token => token.id) : [];
  return createActionResolutionState({id: base.id, parentId: base.parentId, relationship: base.relationship,
    sourceEvent: base.sourceEvent, depth: base.depth, maxDepth: base.maxDepth, ancestry: base.ancestry,
    triggerIdentities: base.triggerIdentities, metadata: {...(base.metadata ?? {}), ...(once ? {once} : {}), ...(spent.length ? {spent} : {})},
    actorSystem: reactorSystem,
    // Its Item's identifier, so its own hit answers "with your <Item>" Triggers as a declared attack's does.
    action: {id: definition.id, type: "action", name: definition.label, system: {definition},
      identifier: (reactionItem as {flags?: {wildpath?: {source?: {identifier?: string}}}} | null)?.flags?.wildpath?.source?.identifier ?? null},
    source: {actorId: reactor.actor.id, actorRef: reactor.actor.uuid, tokenId: reactor.id, tokenRef: reactor.uuid, ...publicName(reactor)},
    targets: [targetRef],
    targeting: {candidates: [targetEntry]},
    context: {spatial: {sceneContext, gridDistance: sceneContext.grid.distance, sourceFootprint, targetFootprints: [targetEntry]},
      ...(unaffected ? {unaffected: [{...targetRef}]} : {}),
      // The reactor's Hit Die outcomes, for the healing it pays with Hit Point Dice (Lifedrinker's).
      ...hitDieContext((reactor.actor as {hitDieOutcomes?(): HitDieOutcomes}).hitDieOutcomes?.())},
    attack: (statistics.attack || rollMode) ? {
      ...attackStatistics,
      ...(attackedBonus ? {bonusByTarget: {[target.id]: attackedBonus}} : {}),
      ...(rollMode ? {rollMode, rollModeSources} : {}),
      breakdown: (attackRecord as unknown as (args: Data) => unknown)({actor: reactor.actor, token: reactor, measured, target: actor, sources: rollModeSources,
        item: reactionItem, definition, statistic: attackStatistics.statistic}), ...ownRoll.attack, ...(forced ? {outcomesByTarget: {[target.id]: forced}} : {})} : null,
    save,
    ...(ownRoll.check ? {check: ownRoll.check} : {}),
    // Damage added to its own critical hit (2014 Divine Smite) has its dice doubled too.
    damage: ((definition.damage?.length ?? 0) && ownCriticalHit(base.sourceEvent, reactor, target))
      ? {...(statistics.damage ?? {}), ...damageParts, critical: true} : statistics.damage && {...statistics.damage, ...damageParts},
    ...(statistics.healing ? {healing: statistics.healing} : {}),
    ...effectDcBonuses(reactor.actor, definition, reactionItem),
    selectedPaymentOptionId: args.candidate.selectedPaymentOption?.id ?? null,
    // A spell cast as a Reaction rolls Boon of Spell Recall's d4 like any other (Shield, Divine Smite).
    slotRecall: slotRecallFor(reactor.actor),
    ...(concentration ? {concentration: concentration.input} : {}),
    durability: {targetSystems: Object.fromEntries(targetKeys.map(key => [key, targetSystem])),
      ...((multiplier !== 1) ? {multipliersByTarget: Object.fromEntries(targetKeys.map(key => [key, multiplier]))} : {}),
      ...(profile ? {adjustmentProfiles: Object.fromEntries(targetKeys.map(key => [key, structuredClone(profile)]))} : {}),
      // Its own damage's ignored Resistances (an Opportunity Attack with Boon of Irresistible Offense).
      ...(ignored ? {adjustments: ignored} : {}),
      ...(verdict ? {dropVerdictsByTarget: {[target.id]: verdict}} : {}),
      ...(zeroHp ? {zeroHpByTarget: {[target.id]: zeroHp}} : {}), ...(deathWard ? {deathWardsByTarget: {[target.id]: deathWard}} : {}),
      ...(onReduce ? {onReduce: {...onReduce, hostileKeys}} : {})}});
}

/** Whether `reactor`'s own attack, the event it answers, was a critical hit on `target`. */
function ownCriticalHit(event: unknown, reactor: Token, target: Token) {
  const data = event as {source?: {tokenId?: string | null}; data?: {attackResolution?: {hits?: Array<{outcome?: string;
    target?: {tokenId?: string | null}}>}}} | null;
  return (data?.source?.tokenId === reactor.id) && (data?.data?.attackResolution?.hits ?? [])
    .some(hit => (hit.outcome === "criticalHit") && (hit.target?.tokenId === target.id));
}

/**
 * Reaction services for movement: the mover and every observer as participants, and a child-state factory
 * that makes a reaction to a proposed step target the mover where that step starts, or itself (`targetChoice.from:
 * "self"`). Serves both the staged
 * movement host and the native checkpoint path.
 */
export function foundryMovementReactionServices({game, token, supplied, adapter, sceneContext, targetPosition, prepareSave}: {
  prepareSave?: PrepareSave | undefined; game: MovementReactionGame; token: Token; supplied: SuppliedServices; adapter: GridAdapter;
  sceneContext: {grid: {distance: number}}; targetPosition: (footprint: TokenGridFootprint) => Data;
}) {
  const observers = [...new Set((supplied.movement?.observers ?? []).map(o => o.token))];
  const {actorDocuments, controllers, resourcesByActor} = reactionParticipants(game, [token, ...observers]);
  const services = {...supplied, targetActors: {...actorDocuments}, reactions: {...supplied.reactions,
    resourcesByActor, actorDocumentsByActor: actorDocuments, controllerUserIdsByActor: controllers,
    createChildState: (args: ChildContext) => {
      // Only a proposed step supplies a logical target.
      const previous = proposedStepStart(args.parentState);
      if (!previous) {
        // One to the reaction itself (Shield on an Opportunity Attack) is an ordinary Action's.
        const nested = token.parent ? foundryActionReactionServices({game, scene: token.parent as unknown as Scene, token, supplied, prepareSave}) : null;
        return createActionReactionChildState({...args, services: {...supplied, ...args.services, reactions: nested?.services.reactions ?? supplied.reactions ?? {}}});
      }
      const reactor = reactorFor(args.candidate, observers);
      // A step names only its mover (`trigger-source`, the default) and no other creature, nor anyone to pick from.
      const from = (args.candidate.actionDefinition ?? args.candidate.action)?.targetChoice?.from;
      if (from && (from !== "self") && (from !== "trigger-source")) {
        throw new Error(`A movement reaction acts on the mover or itself, not targetChoice.from "${from}".`);
      }
      // From another creature's space (createFoundryReactionProvider's opportunityOrigins), while it may still act from there;
      // else it fails, saying so, and pays nothing.
      const actFrom = (args.candidate as {payload?: {actFrom?: {tokenId: string}}}).payload?.actFrom;
      const origin = actFrom ? actingOrigins(((args.candidate.actionDefinition ?? args.candidate.action) as {actsFrom?: ActsFrom} | undefined)?.actsFrom,
        reactor as unknown as OriginToken, {user: {isGM: true}}).find(entry => entry.id === actFrom.tokenId) : null;
      if (actFrom && !origin) throw impossible("ORIGIN_GONE", "The creature whose space it is made from is gone.");
      const measured = standingFrom(reactor as never, origin as never) as Token;
      const sourceResult = adapter.tokenToFootprint(measured, {position: measured.toObject(true)});
      if (!sourceResult.ok || !("footprint" in sourceResult) || !sourceResult.footprint) throw new Error("Reaction source footprint is invalid.");
      if (from === "self") {
        const own = adapter.tokenToTargetFootprint(reactor, {position: reactor.toObject(true)});
        if (!own.ok || !("tokenFootprint" in own) || !own.tokenFootprint) throw new Error("Reaction source footprint is invalid.");
        return reactionChildState({args, game, reactor, target: reactor, targetFootprint: own.tokenFootprint as Data,
          sourceFootprint: sourceResult.footprint, sceneContext, prepareSave, savers: [reactor]});
      }
      const targetResult = adapter.tokenToTargetFootprint(token, {position: targetPosition(previous)});
      if (!targetResult.ok || !("tokenFootprint" in targetResult) || !targetResult.tokenFootprint) throw new Error("Logical movement target footprint is invalid.");
      return reactionChildState({args, game, reactor, measured, target: token,
        targetFootprint: targetResult.tokenFootprint as Data, sourceFootprint: sourceResult.footprint, sceneContext, prepareSave, savers: [token]});
    }}};
  return {services, controllers};
}

/**
 * Reaction services for an ordinary Action: the acting creature and every Token whose triggers subscribe to
 * Action events (`action.declared`, `attack.hit`, `attack.miss`). A reaction Action that targets `self`
 * acts on its own Token; any other acts on the creature whose Action triggered it, where it stands, or on the one its
 * `targetChoice` names.
 * `prepareSave` (the runtime's preparedSaveInput) prepares a reaction's save for the creatures it may target;
 * `configuredSave` does so again once its own options have changed that save (`set-save`), for the same creatures.
 * `casting`: the Action is a spell cast with a slot. Returns null when no such trigger is on the Scene, so Actions without reactors keep their plain path.
 */
export function foundryActionReactionServices({game, scene, token, supplied, prepareSave, casting=false}: {
  casting?: boolean; game: MovementReactionGame; scene: Scene; token: Token; supplied: SuppliedServices; prepareSave?: PrepareSave | undefined;
}) {
  const triggers = ((supplied.reactions?.triggers ?? []) as Trigger[])
    .filter(trigger => !String(trigger.event?.type ?? "").startsWith("movement."));
  const reactors = [...new Set(triggers.map(trigger => trigger.owner?.tokenId ? scene.tokens.get(trigger.owner.tokenId) : null))]
    .filter((reactor): reactor is Token => !!reactor);
  if (!reactors.length) return null;
  const adapter = createFoundryV14TacticalGridAdapter({scene});
  const sceneContext = adapter.getSceneContext();
  if (!sceneContext.ok || !("context" in sceneContext)) return null;
  const grid = sceneContext.context as {grid: {distance: number}};
  const participants = [token, ...reactors.filter(reactor => reactor.id !== token.id)];
  const {actorDocuments, controllers, resourcesByActor} = reactionParticipants(game, participants, casting ? token.actor : null);
  const services = {...supplied, targetActors: {...actorDocuments}, reactions: {...supplied.reactions, triggers,
    resourcesByActor, actorDocumentsByActor: actorDocuments, controllerUserIdsByActor: controllers,
    createChildState: (args: ChildContext) => {
      const reactor = reactorFor(args.candidate, reactors);
      const definition = args.candidate.actionDefinition ?? args.candidate.action;
      const event = (args.baseChildState.sourceEvent ?? args.candidate.event) as {source?: {tokenId?: string | null};
        targets?: Array<{tokenId?: string | null}>} | null;
      // The one rule its offer's aimed push reads too; "creatures" is picked in its targeting stage, from this one on.
      const targetId = reactionTargetTokenId(definition, reactor.id, event);
      const target = (targetId === reactor.id) ? reactor
        : participants.find(t => t.id === targetId) ?? scene.tokens.get(String(targetId ?? "")) ?? null;
      if (!target) throw impossible("TARGET_GONE", "A reaction's target must be a Token on this Scene.");
      const targetResult = adapter.tokenToTargetFootprint(target, {disposition: DISPOSITIONS[String(target.disposition ?? 0)]});
      if (!targetResult.ok || !("tokenFootprint" in targetResult) || !targetResult.tokenFootprint) throw new Error("Reaction target footprint is invalid.");
      const sourceResult = adapter.tokenToSpace(reactor);
      if (!sourceResult.ok || !("footprint" in sourceResult) || !sourceResult.footprint) throw new Error("Reaction source footprint is invalid.");
      // Who may save against it: its target (Hellish Rebuke's attacker), or each creature on its Scene when its creature
      // picks one as it runs (`targetChoice.from: "creatures"`, the pick then offering only those prepared). Their
      // controllers join the reaction's, so each rolls its own save and answers its own Legendary Resistance.
      const savers = !definition?.save ? [] : (definition.targetChoice?.from === "creatures")
        ? [...((reactor.parent as {tokens?: Iterable<Token>}).tokens ?? [])].filter(token => token.actor) : [target];
      // Its target's too: a save to stay up at 0 Hit Points is that creature's.
      for (const [key, ids] of Object.entries(reactionParticipants(game, [target, ...savers]).controllers)) controllers[key] ??= ids;
      return reactionChildState({args, game, reactor, target, targetFootprint: targetResult.tokenFootprint as Data,
        sourceFootprint: sourceResult.footprint, sceneContext: grid, prepareSave, savers});
    },
    configuredSave: ({state, definition}: {state: ResolutionState; definition: ActionDefinition}) => {
      const reactor = reactors.find(token => token.id === (state.source as {tokenId?: string | null} | null)?.tokenId);
      const prepared = (state.input as {save?: {rollModesByTarget?: Record<string, unknown>} | null} | null)?.save?.rollModesByTarget;
      if (!reactor || !prepared) return null;
      const savers = [...((reactor.parent as {tokens?: Iterable<Token>}).tokens ?? [])].filter(token => token.actor && Object.hasOwn(prepared, token.id));
      const item = actionItemOf(reactor, definition.id);
      return prepareSave?.({definition, actor: reactor.actor, item, sourceToken: reactor, savers: savers.map(token => ({actor: token.actor, token}))}) ?? null;
    }}};
  return {services, actorDocuments, controllers};
}

/** Where a proposed step starts: the staged movement host's proposal, or a hosted `movement.transition-proposed` event. */
function proposedStepStart(parent: ResolutionState): TokenGridFootprint | null {
  if (parent.metadata.host === "movement") {
    return (parent.results.proposedMovement as {data: {previous: TokenGridFootprint}}).data.previous;
  }
  const event = parent.sourceEvent as {type?: string; data?: {previous?: TokenGridFootprint}} | null;
  return (parent.metadata.host === "triggered-event") && (event?.type === PROPOSED_EVENT) ? event.data?.previous ?? null : null;
}

/** The Foundry position that places `token` on `footprint`, relative to a known origin position and anchor. */
export function footprintPositionUpdates({adapter, token, origin, originAnchor, footprint}: {
  adapter: GridAdapter; token: Token; origin: Data; originAnchor: TokenGridFootprint["anchor"]; footprint: TokenGridFootprint;
}): Data {
  const from = adapter.fieldToCenterPoint(originAnchor);
  const to = adapter.fieldToCenterPoint(footprint.anchor);
  if (!from.ok || !to.ok || !("point" in from) || !("point" in to)) throw new Error("Cannot translate tactical anchor to Foundry position.");
  const stands = (adapter.tokenToFootprint(token, {position: origin}) as {footprint?: TokenGridFootprint}).footprint?.levels;
  const climbed = (footprint.levels && stands) ? footprint.levels.bottom - stands.bottom : 0;
  const updates = {x: Number(origin.x) + to.point.x - from.point.x, y: Number(origin.y) + to.point.y - from.point.y,
    ...(climbed ? {elevation: (Number(origin.elevation) || 0) + (climbed * (Number((token.parent as {grid?: {distance?: number}}).grid?.distance) || 5))} : {})};
  const verified = adapter.tokenToFootprint(token, {position: {...origin, ...updates}});
  if (!verified.ok || !("footprint" in verified) || JSON.stringify(verified.footprint?.fields) !== JSON.stringify(footprint.fields)) {
    throw new Error("Foundry position does not represent the planned tactical footprint.");
  }
  return updates;
}

/**
 * A native drag's before-step reaction window: the `movement.transition-proposed` event for one approved
 * step (relations to every observer's reach), and the services that resolve reactions to it. Foundry holds
 * the Token at the step's start while its segment approval is pending, so `previous` is where it stands.
 * `prepareSave` as for an Action's (foundryActionReactionServices).
 */
export function foundryBeforeStepReaction({game, scene, token, supplied, eventId, movement, step, prepareSave}: {
  prepareSave?: PrepareSave;
  game: MovementReactionGame; scene: Scene; token: Token; supplied: SuppliedServices; eventId: string;
  movement: {movementId: string; movementKind: string; movementMode: string};
  step: {transitionIndex: number; previous: TokenGridFootprint; proposed: TokenGridFootprint; transition: Data; cumulativeCost: number};
}) {
  const adapter = createFoundryV14TacticalGridAdapter({scene});
  const sceneContext = adapter.getSceneContext();
  if (!sceneContext.ok || !("context" in sceneContext)) throw new Error("Movement reactions require a tactical grid.");
  const origin = token.toObject(true);
  const current = adapter.tokenToFootprint(token, {position: origin});
  if (!current.ok || !("footprint" in current) || !current.footprint) throw new Error("Moving Token footprint is invalid.");
  const originAnchor = current.footprint.anchor;
  const observers = (supplied.movement?.observers ?? []).map(observer => {
    const stands = observer.from ?? observer.token;
    const result = adapter.tokenToFootprint(stands, {position: stands.toObject(true)});
    if (!result.ok || !("footprint" in result) || !result.footprint) throw new Error("Movement observer footprint is invalid.");
    // Legacy JS widens the canonical footprint's literal type; success was checked above.
    return {id: observer.id, footprint: result.footprint as TokenGridFootprint, reachFields: observer.reachFields, context: observer.context ?? {}};
  });
  const actor = token.actor;
  // Its public name: an Opportunity Attack's prompt says who is moving.
  const source = {actorId: actor.id, actorRef: actor.uuid, tokenId: token.id, tokenRef: token.uuid, ...publicName(token)};
  const event = createAutomationEvent({id: eventId, type: PROPOSED_EVENT, phase: "interrupt", source,
    data: {...movement, ...step, relations: movementTransitionRelations(step.previous, step.proposed, observers)}});
  const {services} = foundryMovementReactionServices({game, token, supplied, adapter, prepareSave,
    sceneContext: sceneContext.context as {grid: {distance: number}},
    targetPosition: footprint => ({...origin, ...footprintPositionUpdates({adapter, token, origin, originAnchor, footprint})})});
  return {event, services};
}
