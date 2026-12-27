import type {ResolutionState, TokenGridFootprint, ActionDefinition} from "../types/contracts.js";
import {createFoundryV14TacticalGridAdapter} from "./foundry-v14-tactical-grid-adapter.mjs";
import {foundryActorSystemSnapshot} from "./foundry-v14-actor-system-adapter.mjs";
import {createActionResolutionState, createActionReactionChildState} from "../resolvers/action-pipeline-resolver.mjs";
import {reactionTargetTokenId} from "../resolvers/reaction-resolver.mjs";
import {actionCombatStatistics, attackAbility, attackForcedOutcome, attackRollMode, attackTags, damageMultiplier, ignoredDefenses, resolveActorDefense, slotRecallFor} from "../helpers/combat-statistics.mjs";
import {conditionsFrom} from "../helpers/effect-sources.mjs";
import {combatTurnContext} from "./foundry-v14-creature-tokens.mjs";
import {movedToward} from "./foundry-v14-forced-movement.mjs";
import {hitDieContext} from "../helpers/spellcasting.mjs";
import {footprintDistance} from "../helpers/grid-footprints.mjs";
import {combatTurnKey} from "../helpers/combat.mjs";
import {alliesOf, allyNearTarget, enemiesWithin, helpedByAlly, inTheAir} from "./foundry-v14-auras.mjs";
import {sunlightContext} from "./foundry-v14-sunlight.mjs";
import {environmentContext} from "./foundry-v14-environment.mjs";
import {attackSight, closeCombatContext, longRangeContext, targetFacts, underwaterContext} from "./foundry-v14-senses.mjs";
import {fearContext} from "./foundry-v14-fear.mjs";
import {economyResourcesFromActorResources} from "../helpers/action-economy.mjs";
import {createAutomationEvent} from "../helpers/automation-events.mjs";
import {publicName, tokenRef} from "../helpers/entity-refs.mjs";
import {movementTransitionRelations} from "../helpers/movement-transition.mjs";
import {zeroHpAgainst} from "./foundry-v14-zero-hp.mjs";
import {tokensHostile} from "./foundry-v14-hostility.mjs";
import {addConcentrationHolders, foundryConcentrationContext, reducedToZeroFor} from "../resolvers/foundry-multiplayer-runtime.mjs";

type Data = Record<string, unknown>;
type GridAdapter = ReturnType<typeof createFoundryV14TacticalGridAdapter>;
export interface User {id: string; isGM?: boolean; active?: boolean}
export interface Actor {id: string; uuid: string; system: Data; toObject(source: boolean): Data; testUserPermission(user: User, level: string): boolean;
  items?: Iterable<{id?: string; type?: string; system?: {definition?: {id?: string}}}>}
export interface Token {id: string; uuid: string; actor: Actor; parent: object; disposition?: number; name?: string; hidden?: boolean;
  toObject(source: boolean): Data;
  testUserPermission(user: User, level: string): boolean}
export interface Scene {tokens: {get(id: string): Token | undefined}}
export interface Observer {id: string; token: Token; reachFields: number; context?: Data}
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
  savers: Array<{actor: Actor; token: Token}>}) => Data | null;

const PROPOSED_EVENT = "movement.transition-proposed";

/** Whether its target is missing Hit Points (`targetDamaged`) and is Bloodied (`targetBloodied`), as the runtime's attacks read. */
function healthContext(actor: unknown) {
  const health = (actor as {system?: {resources?: {health?: {value?: number; max?: number}}}} | null)?.system?.resources?.health;
  const max = Number(health?.max);
  const value = Number(health?.value) || 0;
  return {targetDamaged: Number.isFinite(Number(health?.value)) && (value < max), targetBloodied: (max > 0) && (value <= max / 2)};
}
const DISPOSITIONS: Record<string, string> = {"-1": "hostile", "0": "neutral", "1": "friendly", "-2": "secret"};

/**
 * Actor documents and controllers for every creature a reaction may involve, and live resource snapshots.
 * Each Actor is keyed by uuid and by its Tokens' refs; a base Actor id shared by several unlinked Tokens is
 * ambiguous and omitted, so reaction definitions name synthetic Actors by uuid.
 */
function reactionParticipants(game: MovementReactionGame, tokens: readonly Token[]) {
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
    [key, [...game.users.values()].filter(user => user.active && !user.isGM && value.testUserPermission(user, "OWNER")).map(user => user.id)]));
  for (const ids of Object.values(controllers)) if (!ids.length) ids.push(game.user.id);
  const resourcesByActor = () => {
    const snapshots = new Map(actors.map(value => [value, economyResourcesFromActorResources(foundryActorSystemSnapshot(value))]));
    return Object.fromEntries(Object.entries(actorDocuments).map(([key, value]) => [key, snapshots.get(value)]));
  };
  return {actorDocuments, controllers, resourcesByActor};
}

function reactorFor(candidate: ChildContext["candidate"], tokens: readonly Token[]) {
  const matches = tokens.filter(t => candidate.reactor.tokenId ? t.id === candidate.reactor.tokenId
    : [t.actor.id, t.actor.uuid].includes(candidate.reactor.actorId));
  if (matches.length !== 1) throw new Error("Reaction must resolve to exactly one reacting Token.");
  return matches[0]!;
}

/**
 * The reaction Action's child state: `reactor` acts on one target creature, standing on `targetFootprint`.
 * The reacting Action's own modifiers count for its attack (its Item is found on the reactor by definition id).
 */
function reactionChildState({args, game, reactor, target, targetFootprint, sourceFootprint, sceneContext, prepareSave, savers=[]}: {
  args: ChildContext; game: MovementReactionGame; reactor: Token; target: Token; targetFootprint: Data; sourceFootprint: unknown;
  sceneContext: {grid: {distance: number}}; prepareSave?: PrepareSave | undefined; savers?: readonly Token[];
}) {
  let definition = args.candidate.actionDefinition ?? args.candidate.action;
  if (!definition) throw new Error("A reaction requires an ActionDefinition.");
  const underwater = underwaterContext(reactor as never, definition as never);
  // Beyond its normal range an underwater weapon can't hit, so its range check refuses that.
  if (underwater.weaponUnderwater && definition.range?.long) definition = {...definition, range: {...definition.range, long: null}} as typeof definition;
  const actor = target.actor;
  const defenseKey = definition.attack?.defenseKey ?? "ac";
  const defense = resolveActorDefense(actor, defenseKey);
  const targetEntry = {...targetFootprint, defense, defenses: {[defenseKey]: defense}};
  const reactionItem = [...(reactor.actor.items ?? [])].find(entry => entry.type === "action"
    && entry.system?.definition?.id === definition.id) ?? null;
  // The same advantage, disadvantage and forced critical hits as any attack: a Prone target within 5 ft, a Paralyzed one.
  const type = definition.attack?.type ?? null;
  const fields = footprintDistance(sourceFootprint as never, (targetFootprint as {footprint: never}).footprint);
  const distance = Number.isFinite(fields) ? fields * sceneContext.grid.distance : null;
  const attackDefinitionTags = [...((definition as {tags?: readonly string[]}).tags ?? [])];
  const ability = definition.attack ? (attackAbility as unknown as (a: unknown, d: unknown, o: Data) => string | null)(reactor.actor, definition.attack,
    {tags: attackDefinitionTags}) : null;
  // Its tags, as an Action's own attacks see them (its weapon, the weapon's kind, melee or ranged).
  const {tags} = (attackTags as unknown as (a: unknown, d: unknown, o: Data) => {tags: string[]})(reactor.actor, definition, {item: reactionItem, ability});
  // shortcut: a reaction's healing bonus by cast level reads the spell's own level; upgrade when its slot is known here.
  const spellLevel = (definition as {metadata?: {spellLevel?: unknown}}).metadata?.spellLevel;
  const context = {tags, ...(Number.isFinite(spellLevel) ? {castLevel: spellLevel} : {}), attack: {type, ...(Number.isFinite(fields) ? {adjacent: distance! <= 5, distance} : {}),
    ...attackSight({attacker: reactor.actor as never, target: actor as never, attackerToken: reactor as never, targetToken: target as never, distance}),
    // A ranged one beside an enemy, as the runtime's own attacks see it, its target where it stands (a mover at its step).
    ...closeCombatContext(reactor as never, {item: reactionItem, definition,
      footprints: {[target.id]: (targetFootprint as {footprint?: unknown}).footprint}}),
    ...longRangeContext(definition as Parameters<typeof longRangeContext>[0], distance), ...underwater,
    fromTarget: (conditionsFrom as unknown as (holder: unknown, source: unknown) => Data)(reactor.actor, actor),
    fromAttacker: (conditionsFrom as unknown as (holder: unknown, source: unknown) => Data)(actor, reactor.actor),
    allyNearTarget: allyNearTarget(reactor as never, target as never, (targetFootprint as {footprint?: Data}).footprint ?? null),
    helpedByAlly: helpedByAlly(reactor as never, actor as never), attackerAllies: alliesOf(reactor as never),
    // Its target's health, as an Action's own attacks see it (Colossus Slayer, Blood Frenzy; Warrior's Wrath).
    ...healthContext(actor),
    // What it is and whether it is in the air, and what attacks it.
    targetType: (actor.system?.details as Data | undefined)?.type || null, attackerType: (reactor.actor.system?.details as Data | undefined)?.type || null,
    targetSubtype: (actor.system?.details as Data | undefined)?.subtype || null, attackerSubtype: (reactor.actor.system?.details as Data | undefined)?.subtype || null,
    movedToward: movedToward(reactor as never, target as never), targetFlying: inTheAir(target as never),
    // ... the combat's round and whether it has taken a turn (Assassinate).
    ...combatTurnContext(reactor as never, target as never, game as never),
    // Whose turn it is, and its target's side, immunities and place.
    ...targetFacts(reactor, target, {attacker: reactor.actor, target: actor, game}),
    // An attack answering a creature's move is an Opportunity Attack (2024 Escape the Horde gives it Disadvantage).
    // ... or one a feature makes as one (Sentinel's, tagged "opportunity").
    opportunity: (((args.baseChildState.sourceEvent ?? args.candidate.event) as {type?: string} | null)?.type === PROPOSED_EVENT)
      || attackDefinitionTags.includes("opportunity")},
    // Its target as a related creature, as an Action's own attacks see it (Terror Frenzy's Frightened creature).
    related: {target: actor}, enemiesWithin: enemiesWithin(reactor as never),
    ...sunlightContext(reactor as never), ...environmentContext(reactor as never), ...fearContext(reactor as never)};
  const rollMode = definition.attack ? (attackRollMode as unknown as (a: unknown, t: unknown, o: Data) => string)(reactor.actor, actor,
    {type, statistic: definition.attack.statistic ?? null, item: reactionItem, ability, context}) : null;
  const criticalBy = {type, context, attacker: reactor.actor, definition, item: reactionItem};
  const forced = definition.attack ? (attackForcedOutcome as unknown as (t: unknown, o: Data) => string | null)(actor, criticalBy) : null;
  // Its target's own Modifiers on attacks against it (`attacked`), as a declared attack's (foundryAttackBonuses).
  const attackedBonus = definition.attack ? Number((actor as unknown as {getStatistic?(domain: string, options: Data): {totalModifier?: number}})
    .getStatistic?.("attacked", {context, auras: true, tags: [...tags, ...Object.keys(context.attack.fromAttacker).map(id => `from:${id}`)]})?.totalModifier) || 0 : 0;
  // Its damage doubled on this creature (`double`).
  const multiplier = (damageMultiplier as unknown as (a: unknown, d: unknown, o: Data) => number)(reactor.actor, definition,
    {item: reactionItem, contextOf: () => context});
  // The same attack and damage statistics as any Action: an opportunity attack adds the ability modifier and bonuses,
  // and extra damage sees this attack (Sneak Attack on an Opportunity Attack).
  const statistics = actionCombatStatistics(reactor.actor, definition, {item: reactionItem,
    turn: combatTurnKey(reactor.actor), context: {...context, attack: {...context.attack, rollMode}}, target: actor});
  const ignored = (ignoredDefenses as unknown as (a: unknown, o: Data) => Data | null)(reactor.actor, {tags: attackDefinitionTags, attack: definition.attack, context,
    item: reactionItem});
  const targetSystem = foundryActorSystemSnapshot(actor);
  const profile = (actor as {getDamageProfile?(options?: {token?: unknown}): Data | null}).getDamageProfile?.({token: target}) ?? null;
  const targetKeys = [actor.id, actor.uuid, `actor:${actor.id}`];
  const base = args.baseChildState;
  // A once-a-turn reaction (Stunning Strike) records its use when it pays (`metadata.once`).
  const once = (args.candidate as {payload?: {once?: Data}}).payload?.once;
  const targetRef = {id: actor.id, actorId: actor.id, actorRef: actor.uuid, tokenId: target.id, defense, ...publicName(target)};
  // A creature its rules leave untouched by this reaction (`Unaffected`; its own on itself excepted) stays targeted, so
  // the reaction is spent, and the pipeline leaves it out of what it does, as for a declared Action.
  const unaffected = (actor !== reactor.actor)
    && !!(actor as {unaffectingRule?(definition: ActionDefinition): unknown}).unaffectingRule?.(definition);
  // Its save, prepared as an Action's target's is (its bonus, modes, forced outcomes, cover).
  const save = definition.save ? prepareSave?.({definition, actor: reactor.actor, item: reactionItem, sourceToken: reactor,
    savers: savers.map(token => ({actor: token.actor, token}))}) ?? null : null;
  // Its damage makes a concentrating creature's Concentration check as an Action's does (its target, or another it moves
  // to), and the effects a broken one ends are committed on their holders.
  const concentration = foundryConcentrationContext({game: game as never, scene: reactor.parent as never, sourceToken: reactor as never,
    targetEntries: [{actor: actor as never, hint: {tokenId: target.id, sceneId: (target.parent as {id?: string} | null)?.id ?? null}}] as never});
  if (concentration && args.services?.targetActors) addConcentrationHolders(args.services.targetActors, concentration);
  // What keeps its target up at 0 Hit Points or from an instant death, and its own reward for dropping a hostile creature
  // (Dark One's Blessing on a Hellish Rebuke), as for a declared Action.
  const payers = args.services?.targetActors as Record<string, unknown> | undefined;
  const {zeroHp, deathWard} = zeroHpAgainst(actor as unknown as Data, targetSystem as Data, definition as unknown as Data, payer => { if ( payers ) payers[payer.uuid] ??= payer; });
  const reactorSystem = foundryActorSystemSnapshot(reactor.actor);
  const onReduce = definition.damage?.length ? (reducedToZeroFor as (actor: unknown, system: unknown) => Data | null)(reactor.actor, reactorSystem) : null;
  // Every hostile creature's Token, as its target may still be picked or changed (`targetChoice`, `retarget`).
  const hostileKeys = onReduce ? [...((reactor.parent as {tokens?: Iterable<Token>} | null)?.tokens ?? [])]
    .filter(token => tokensHostile(reactor as never, token as never, game as never)).map(token => token.id) : [];
  return createActionResolutionState({id: base.id, parentId: base.parentId, relationship: base.relationship,
    sourceEvent: base.sourceEvent, depth: base.depth, maxDepth: base.maxDepth, ancestry: base.ancestry,
    triggerIdentities: base.triggerIdentities, metadata: once ? {...(base.metadata ?? {}), once} : base.metadata,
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
      ...hitDieContext((reactor.actor as {hitDieOutcomes?(): {maximum: boolean; factor: number}}).hitDieOutcomes?.())},
    attack: (statistics.attack || rollMode) ? {
      ...(statistics.attack ? {statistic: statistics.attack.statistic, modifierTotal: statistics.attack.modifierTotal,
        ...(statistics.attack.dice ? {dice: statistics.attack.dice} : {}),
        // Its critical range (Improved Critical) and its d20's floor (Trance of Order), as on a declared attack.
        ...(statistics.attack.policy ? {policy: statistics.attack.policy} : {}),
        ...(statistics.attack.naturalMinimum ? {naturalMinimum: statistics.attack.naturalMinimum} : {}),
        // Its weapon and its working bindings, which its attack events carry (`weapon:<id>`, `enchanted:<key>`): an
        // Opportunity Attack's too.
        ...(statistics.attack.weaponId ? {weaponId: statistics.attack.weaponId} : {}),
        ...(statistics.attack.weaponFormIds ? {weaponFormIds: statistics.attack.weaponFormIds} : {}),
        ...(statistics.attack.ammunitionId ? {ammunitionId: statistics.attack.ammunitionId} : {}),
        ...(statistics.attack.itemIds ? {itemIds: statistics.attack.itemIds} : {}),
        ...(statistics.attack.enchantments ? {enchantments: statistics.attack.enchantments} : {}),
        ...(statistics.attack.magical ? {magical: true} : {})} : {}),
      ...(attackedBonus ? {bonusByTarget: {[target.id]: attackedBonus}} : {}),
      ...(rollMode ? {rollMode} : {}), ...(forced ? {outcomesByTarget: {[target.id]: forced}} : {})} : null,
    save,
    // Damage added to its own critical hit (2014 Divine Smite) has its dice doubled too.
    damage: ((definition.damage?.length ?? 0) && ownCriticalHit(base.sourceEvent, reactor, target))
      ? {...(statistics.damage ?? {}), critical: true} : statistics.damage,
    ...(statistics.healing ? {healing: statistics.healing} : {}),
    selectedPaymentOptionId: args.candidate.selectedPaymentOption?.id ?? null,
    // A spell cast as a Reaction rolls Boon of Spell Recall's d4 like any other (Shield, Divine Smite).
    slotRecall: slotRecallFor(reactor.actor),
    ...(concentration ? {concentration: concentration.input} : {}),
    durability: {targetSystems: Object.fromEntries(targetKeys.map(key => [key, targetSystem])),
      ...((multiplier > 1) ? {multipliersByTarget: Object.fromEntries(targetKeys.map(key => [key, multiplier]))} : {}),
      ...(profile ? {adjustmentProfiles: Object.fromEntries(targetKeys.map(key => [key, structuredClone(profile)]))} : {}),
      // Its own damage's ignored Resistances (an Opportunity Attack with Boon of Irresistible Offense).
      ...(ignored ? {adjustments: ignored} : {}),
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
export function foundryMovementReactionServices({game, token, supplied, adapter, sceneContext, targetPosition}: {
  game: MovementReactionGame; token: Token; supplied: SuppliedServices; adapter: GridAdapter;
  sceneContext: {grid: {distance: number}}; targetPosition: (footprint: TokenGridFootprint) => Data;
}) {
  const observers = (supplied.movement?.observers ?? []).map(o => o.token);
  const {actorDocuments, controllers, resourcesByActor} = reactionParticipants(game, [token, ...observers]);
  const services = {...supplied, targetActors: {...actorDocuments}, reactions: {...supplied.reactions,
    resourcesByActor, actorDocumentsByActor: actorDocuments, controllerUserIdsByActor: controllers,
    createChildState: (args: ChildContext) => {
      // Nested reactions to the child use the normal configured factory; only a proposed step supplies a logical target.
      const previous = proposedStepStart(args.parentState);
      if (!previous) return createActionReactionChildState({...args,
        services: {...supplied, reactions: supplied.reactions ?? {}}});
      const reactor = reactorFor(args.candidate, observers);
      // A step names only its mover (`trigger-source`, the default) and no other creature, nor anyone to pick from.
      const from = (args.candidate.actionDefinition ?? args.candidate.action)?.targetChoice?.from;
      if (from && (from !== "self") && (from !== "trigger-source")) {
        throw new Error(`A movement reaction acts on the mover or itself, not targetChoice.from "${from}".`);
      }
      const sourceResult = adapter.tokenToFootprint(reactor, {position: reactor.toObject(true)});
      if (!sourceResult.ok || !("footprint" in sourceResult) || !sourceResult.footprint) throw new Error("Reaction source footprint is invalid.");
      if (from === "self") {
        const own = adapter.tokenToTargetFootprint(reactor, {position: reactor.toObject(true)});
        if (!own.ok || !("tokenFootprint" in own) || !own.tokenFootprint) throw new Error("Reaction source footprint is invalid.");
        return reactionChildState({args, game, reactor, target: reactor, targetFootprint: own.tokenFootprint as Data,
          sourceFootprint: sourceResult.footprint, sceneContext});
      }
      const targetResult = adapter.tokenToTargetFootprint(token, {position: targetPosition(previous)});
      if (!targetResult.ok || !("tokenFootprint" in targetResult) || !targetResult.tokenFootprint) throw new Error("Logical movement target footprint is invalid.");
      return reactionChildState({args, game, reactor, target: token,
        targetFootprint: targetResult.tokenFootprint as Data, sourceFootprint: sourceResult.footprint, sceneContext});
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
 * Returns null when no such trigger is on the Scene, so Actions without reactors keep their plain path.
 */
export function foundryActionReactionServices({game, scene, token, supplied, prepareSave}: {
  game: MovementReactionGame; scene: Scene; token: Token; supplied: SuppliedServices; prepareSave?: PrepareSave | undefined;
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
  const {actorDocuments, controllers, resourcesByActor} = reactionParticipants(game, participants);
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
      if (!target) throw new Error("A reaction's target must be a Token on this Scene.");
      const targetResult = adapter.tokenToTargetFootprint(target, {disposition: DISPOSITIONS[String(target.disposition ?? 0)]});
      if (!targetResult.ok || !("tokenFootprint" in targetResult) || !targetResult.tokenFootprint) throw new Error("Reaction target footprint is invalid.");
      const sourceResult = adapter.tokenToFootprint(reactor);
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
      const item = [...(reactor.actor.items ?? [])].find(entry => entry.type === "action" && entry.system?.definition?.id === definition.id) ?? null;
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
  const updates = {x: Number(origin.x) + to.point.x - from.point.x, y: Number(origin.y) + to.point.y - from.point.y};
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
 */
export function foundryBeforeStepReaction({game, scene, token, supplied, eventId, movement, step}: {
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
    const result = adapter.tokenToFootprint(observer.token, {position: observer.token.toObject(true)});
    if (!result.ok || !("footprint" in result) || !result.footprint) throw new Error("Movement observer footprint is invalid.");
    // Legacy JS widens the canonical footprint's literal type; success was checked above.
    return {id: observer.id, footprint: result.footprint as TokenGridFootprint, reachFields: observer.reachFields, context: observer.context ?? {}};
  });
  const actor = token.actor;
  // Its public name: an Opportunity Attack's prompt says who is moving.
  const source = {actorId: actor.id, actorRef: actor.uuid, tokenId: token.id, tokenRef: token.uuid, ...publicName(token)};
  const event = createAutomationEvent({id: eventId, type: PROPOSED_EVENT, phase: "interrupt", source,
    data: {...movement, ...step, relations: movementTransitionRelations(step.previous, step.proposed, observers)}});
  const {services} = foundryMovementReactionServices({game, token, supplied, adapter,
    sceneContext: sceneContext.context as {grid: {distance: number}},
    targetPosition: footprint => ({...origin, ...footprintPositionUpdates({adapter, token, origin, originAnchor, footprint})})});
  return {event, services};
}
