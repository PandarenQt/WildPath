import {ECONOMY_CAPABILITIES, resolvePaymentOptions, selectDefaultPaymentOption} from "./action-economy.mjs";
import {
  ENTITY_REF_KINDS,
  normalizeEntityRef as normalizeEntityRefString,
  parseEntityRef
} from "./entity-refs.mjs";
import {evaluatePredicate} from "./predicates.mjs";
import {discoverActionConfigurationChoices} from "./action-configuration.mjs";
import {costsAtEvent} from "./action-definitions.mjs";
import {clonePlain} from "./values.mjs";

export const AUTOMATION_EVENT_PHASES = Object.freeze({
  BEFORE: "before",
  INTERRUPT: "interrupt",
  AFTER: "after",
  INFORMATION: "information"
});

export const AUTOMATION_EVENT_TYPES = Object.freeze({
  ACTION_DECLARED: "action.declared",
  // A creature's own Action, used by a user, once it has committed (an automatic Trigger's follow-up: Beguiling Magic).
  ACTION_COMPLETED: "action.completed",
  // Its creature cast a spell ("when you cast", Q24): a completed cast, or one a counter stopped once its casting began
  // (tagged `countered`), which never reports action.completed ("after you cast").
  ACTION_CAST: "action.cast",
  // An Action another creature or its own used has reached its creature, hit or missed, once that Action completed (`{self,
  // hitsOnTarget, missesOnTarget, ...}`), tagged as the Action is: "after a spell targets you".
  ACTION_RECEIVED: "action.received",
  ACTION_VALIDATED: "action.validated",
  TARGETS_SELECTED: "targets.selected",
  PAYMENT_REQUIRED: "payment.required",
  PAYMENT_COMMITTED: "payment.committed",
  ATTACK_ROLL: "attack.roll",
  ATTACK_HIT: "attack.hit",
  ATTACK_MISS: "attack.miss",
  // An Action's ability check that succeeded, before its outcome counts (Cutting Words may still turn it).
  CHECK_SUCCEEDED: "check.succeeded",
  // The same for one that failed (a contest whose other side held tells of that side's success instead).
  CHECK_FAILED: "check.failed",
  SAVE_ROLL: "save.roll",
  SAVE_SUCCESS: "save.success",
  SAVE_FAILURE: "save.failure",
  DAMAGE_APPLIED: "damage.applied",
  // A push or pull an Action is about to make, before its Tokens move (Dwarven Plate shortens it). Not "movement.*":
  // Action reaction services drop those (foundry-v14-reaction-services).
  PUSH_APPLIED: "push.applied",
  // A reaction's reduction (`rider.reduceDamage`) took damage off a creature, once that damage is planned (Deflect Attacks'
  // Redirect when it reached 0). Apart from damage.applied, which lists only creatures still taking some.
  DAMAGE_REDUCED: "damage.reduced",
  HEALING_APPLIED: "healing.applied",
  EFFECT_APPLIED: "effect.applied",
  // An effect deleted for any reason but a rollback or its replacement: its own Triggers run on its creature (Haste's lethargy).
  EFFECT_ENDED: "effect.ended",
  MOVEMENT_STARTED: "movement.started",
  MOVEMENT_TRANSITION: "movement.transition",
  MOVEMENT_COMPLETED: "movement.completed",
  MOVEMENT_INTERRUPTED: "movement.interrupted",
  AREA_ENTERED: "area.entered",
  AREA_EXITED: "area.exited",
  INITIATIVE_ROLLED: "initiative.rolled",
  TURN_STARTED: "turn.started",
  TURN_ENDED: "turn.ended",
  // A round of its creature's combat began or is over (`{round}`), once each: a Trigger's `rounds` picks which (inRounds).
  ROUND_STARTED: "round.started",
  ROUND_ENDED: "round.ended",
  REST_COMPLETED: "rest.completed",
  // A creature's pool changed or overfilled through a committed payment or restore (`{resourceId, from, to, past}`): a
  // wand's last charge spent (`to` 0), a Staff of the Magi absorbing past its maximum (`past` 1 or more).
  POOL_CHANGED: "pool.changed",
  // Its creature's Action reduced another creature to 0 Hit Points and nothing kept it up (`{killed, targetType, targetSubtype, hostile, size,
  // challenge}`).
  CREATURE_DROPPED: "creature.dropped",
  // Its creature dropped to 0 Hit Points, whatever took them (the dying adapter): not `creature.dropped`, told to whoever did it.
  CREATURE_DOWNED: "creature.downed",
  // Its creature came down from a fall (`{feet, damage, landedOn}`), the creatures it landed on its targets (the falling adapter).
  FALL_LANDED: "fall.landed",
  // Its creature died (the dying adapter).
  CREATURE_DIED: "creature.died",
  // Its creature's check, save or attack roll in a completed Action, rerolls and offers settled (`{test, ability, skill,
  // success, natural, total, margin}`): "when you roll a natural 1 on a save".
  TEST_RESOLVED: "test.resolved",
  // Its creature regained Hit Points, from an Action, Hit Dice, a rest or an edit, whoever healed it (`{amount, overheal,
  // self, healer}`, `hitDice` too for Hit Dice): never Temporary Hit Points, nor a write that is no healing (`notHealing`)
  // or a rollback. Not `healing.applied`, which names a healer's own rewards.
  HEALING_RECEIVED: "healing.received",
  // Its creature rolled its death save at its turn's start and the outcome counts (`{success, natural, total, margin,
  // successes, failures, stable, died}`): the dying adapter raises it, never as a `test.resolved`.
  DEATH_SAVE_RESOLVED: "deathSave.resolved",
  // A creature its creature summoned dropped to 0 Hit Points or left (`{reason: "dropped" | "left", ...}`: summonEnded).
  SUMMON_ENDED: "summon.ended",
  // Gear its creature carries was equipped, or attuned to: only that Item's own Triggers answer (onGearChanged).
  GEAR_EQUIPPED: "gear.equipped",
  GEAR_ATTUNED: "gear.attuned",
  // World time the GM moved on: a Trigger with `every: {value, units}` runs once per interval it covered (Ring of Regeneration),
  // one with `at` (an hour of the day) once each time it passed that hour (hoursPassed).
  TIME_ELAPSED: "time.elapsed"
});

/**
 * Whether a round is one of a round Trigger's (`rounds: {from?, every?}`): from round `from` on, every `every`th from there;
 * without `from`, the rounds `every` divides ("every third round": 3, 6, 9). No `rounds` is each round.
 */
export function inRounds(rounds, round) {
  const every = rounds?.every ?? 1;
  const from = rounds?.from ?? every;
  return (round >= from) && (((round - from) % every) === 0);
}

/** How often the clock passed `hour` (0 is midnight) in the `seconds` up to `worldTime`, a day as long as `days` (V14's `game.time.calendar.days`) says. */
export function hoursPassed(hour, seconds, worldTime, days=null) {
  const length = (days?.secondsPerMinute ?? 60) * (days?.minutesPerHour ?? 60);
  const day = length * (days?.hoursPerDay ?? 24);
  const passed = time => Math.floor((time - (hour * length)) / day);
  return passed(worldTime) - passed(worldTime - seconds);
}

export const AUTOMATION_TRIGGER_KINDS = Object.freeze({
  AUTOMATION: "automation",
  REACTION: "reaction"
});

export const AUTOMATION_CODES = Object.freeze({
  OK: "OK",
  DISABLED: "DISABLED",
  ALREADY_USED: "ALREADY_USED",
  TYPE_MISMATCH: "TYPE_MISMATCH",
  PHASE_MISMATCH: "PHASE_MISMATCH",
  ACTOR_MISMATCH: "ACTOR_MISMATCH",
  SOURCE_MISMATCH: "SOURCE_MISMATCH",
  TARGET_MISMATCH: "TARGET_MISMATCH",
  TAG_MISMATCH: "TAG_MISMATCH",
  PREDICATE_FAILED: "PREDICATE_FAILED",
  REACTION_ACTOR_MISSING: "REACTION_ACTOR_MISSING",
  REACTION_UNAVAILABLE: "REACTION_UNAVAILABLE"
});

/* -------------------------------------------- */

/**
 * @param {import("../types/contracts.js").AutomationEventOptions} options
 * @returns {import("../types/contracts.js").AutomationEvent}
 */
export function createAutomationEvent({
  id=null,
  type,
  phase=AUTOMATION_EVENT_PHASES.AFTER,
  actorId=null,
  tokenId=null,
  source=null,
  targets=[],
  tags=[],
  data={},
  metadata={}
}={}) {
  if ( !type ) throw new Error("AutomationEvent requires a type.");
  const normalizedSource = source ? normalizeEntityRef(source) : normalizeEntityRef({actorId, tokenId});
  return {
    id: id == null ? null : String(id),
    type,
    phase,
    actorId: actorId ?? normalizedSource.actorId,
    tokenId: tokenId ?? normalizedSource.tokenId,
    source: normalizedSource,
    targets: targets.map(normalizeEntityRef),
    tags: uniqueStrings(tags),
    data: clonePlain(data) ?? {},
    metadata: clonePlain(metadata) ?? {}
  };
}

/* -------------------------------------------- */

export function createTriggerDefinition({
  id,
  kind=AUTOMATION_TRIGGER_KINDS.AUTOMATION,
  event=null,
  match={},
  predicate=null,
  priority=100,
  once=false,
  enabled=true,
  payload={},
  owner=null,
  reaction=null,
  metadata={}
}={}) {
  if ( !id ) throw new Error("TriggerDefinition requires a stable id.");
  return {
    id: String(id),
    kind,
    event: normalizeEventMatcher(event, match),
    predicate,
    priority: Number(priority ?? 100),
    once: !!once,
    enabled: enabled !== false,
    payload: clonePlain(payload) ?? {},
    owner: owner ? normalizeEntityRef(owner) : null,
    reaction: reaction ? normalizeReaction(reaction) : null,
    metadata: clonePlain(metadata) ?? {}
  };
}

/* -------------------------------------------- */

/**
 * How a creature answers a reaction it is offered (Baldur's Gate 3's reaction settings), stored on the reaction's
 * Action Item as `flags.wildpath.reactionPolicy`: `matters` (the default) prompts its controller only when it could change
 * the result (resolvers/reaction-relevance.mjs), `ask` each time, `always` uses it at once, and `never` leaves it out. A
 * turn-end offer (`turnEndOffer`, documents/combat.mjs) reads it too; there, as wherever nothing is judged, `matters` asks.
 */
export const REACTION_POLICIES = Object.freeze(["matters", "ask", "always", "never"]);

/**
 * What a feature that adds Advantage or Disadvantage just before a d20 can be set to (Lucky: `rollModeOffer` with an `add`).
 * It could be offered on every roll, so it has two quieter settings of its own: `disadvantage` asks only when its mode would
 * cancel the one the roll has, `saves` only on saving throws (withRollModeOffers).
 */
export const ROLL_ASK_POLICIES = Object.freeze(["disadvantage", "saves", "matters", "ask", "always", "never"]);

/** Whether an Item is offered before d20s to add a mode, so that it has those settings. */
export function asksBeforeRolls(item) {
  return [item?.flags?.wildpath?.rollModeOffer ?? []].flat().some(spec => spec?.add);
}

/**
 * An Item's setting. One that only touches its creature's own rolls and attacks on it (Lucky) starts on `disadvantage`, as it
 * would ask before nearly every roll of a fight; one for others' rolls is rarer and starts, as all else, on `matters`.
 */
export function reactionPolicyOf(item) {
  const policy = item?.flags?.wildpath?.reactionPolicy;
  if ( !asksBeforeRolls(item) ) return REACTION_POLICIES.includes(policy) ? policy : "matters";
  if ( ROLL_ASK_POLICIES.includes(policy) ) return policy;
  return [item.flags.wildpath.rollModeOffer].flat().every(spec => (spec?.side === "self") || spec?.targeted) ? "disadvantage" : "matters";
}

/**
 * Whether an Item's reaction setting decides anything: it answers with a Reaction, or automatically with a "you can"
 * (`use`) choice, or an Item of `items` answers with it; or it is offered at a turn's end (`turnEndOffer`), before a d20
 * (`rollModeOffer`) or as foretelling dice (`portentDice`). Not a Trigger that says itself how it is answered (`policy`: a Ghoul's Claw asks for
 * its save on every hit, with nothing to decide). As the reaction
 * provider and the dispatcher read it.
 */
export function holdsReactionPolicy(item, items=[]) {
  const {turnEndOffer, portentDice, rollModeOffer} = item?.flags?.wildpath ?? {};
  if ( turnEndOffer || portentDice || rollModeOffer ) return true;
  const triggers = owner => (owner.system?.ruleElements ?? []).filter(({type, enabled}) => (type === "Trigger") && (enabled !== false))
    .map(({data}) => ({...data, kind: data?.kind ?? data?.triggerKind ?? AUTOMATION_TRIGGER_KINDS.AUTOMATION}));
  const definitionId = (item?.type === "action") ? item.system?.definition?.id : null;
  return triggers(item).some(data => {
    if ( data.kind === AUTOMATION_TRIGGER_KINDS.REACTION ) return !data.policy && Boolean(data.action || data.commonAction || data.eachAction || (item.type === "action"));
    if ( data.kind !== AUTOMATION_TRIGGER_KINDS.AUTOMATION ) return false;
    const runs = data.action ?? (item.type === "action" ? item : items.find(each => (each.type === "action") && data.actionId && [each.system?.definition?.id, each.id].includes(data.actionId)))?.system?.definition;
    return (runs?.configuration ?? []).some(choice => choice.id === "use");
  }) || (definitionId != null && items.some(other => (other.type !== "action") && triggers(other)
    .some(data => (data.kind === AUTOMATION_TRIGGER_KINDS.REACTION) && !(data.action || data.commonAction || data.eachAction)
      && (data.reaction?.actionId === definitionId))));
}

export function createReactionTrigger({
  id,
  event,
  match={},
  actorId=null,
  tokenId=null,
  actionId=null,
  actionRef=null,
  action=null,
  cost=null,
  chooser=null,
  predicate=null,
  priority=100,
  once=false,
  enabled=true,
  payload={},
  metadata={}
}={}) {
  return createTriggerDefinition({
    id,
    kind: AUTOMATION_TRIGGER_KINDS.REACTION,
    event,
    match,
    predicate,
    priority,
    once,
    enabled,
    payload,
    owner: {actorId, tokenId},
    reaction: {actorId, tokenId, actionId, actionRef, action, cost, chooser},
    metadata
  });
}

/* -------------------------------------------- */

export function evaluateTrigger(trigger, event, context={}, usedTriggerIds=[]) {
  if ( !trigger.enabled ) return rejected(trigger, event, AUTOMATION_CODES.DISABLED);
  if ( trigger.once && new Set(usedTriggerIds).has(trigger.id) ) {
    return rejected(trigger, event, AUTOMATION_CODES.ALREADY_USED);
  }

  const match = matchAutomationEvent(trigger.event, event);
  if ( !match.ok ) return rejected(trigger, event, match.code, match.reason);

  // Its `tagsAny` and the like read the event's tags, as its `match` does ("not on a critical hit").
  const predicate = evaluatePredicate(trigger.predicate, {event, trigger, tags: event?.tags ?? [], ...context});
  if ( !predicate.ok ) {
    return rejected(trigger, event, AUTOMATION_CODES.PREDICATE_FAILED, predicate.reason);
  }

  return {
    ok: true,
    code: AUTOMATION_CODES.OK,
    dispatch: createDispatchPlan(trigger, event)
  };
}

/* -------------------------------------------- */

export function collectTriggeredAutomations({triggers=[], event, context={}, usedTriggerIds=[]}={}) {
  const matches = [];
  const rejected = [];
  for ( const trigger of triggers ) {
    const evaluation = evaluateTrigger(trigger, event, context, usedTriggerIds);
    if ( evaluation.ok ) matches.push(evaluation.dispatch);
    else rejected.push(evaluation);
  }

  return {
    matches: matches.sort(byPriority),
    rejected
  };
}

/* -------------------------------------------- */

export function collectReactionWindows({
  triggers=[],
  event,
  resourcesByActor={},
  context={},
  usedTriggerIds=[],
  policies={}
}={}) {
  const reactionTriggers = triggers.filter(trigger => trigger.kind === AUTOMATION_TRIGGER_KINDS.REACTION);
  const result = collectTriggeredAutomations({triggers: reactionTriggers, event, context, usedTriggerIds});
  const windows = [];
  const rejected = [...result.rejected];

  for ( const dispatch of result.matches ) {
    const actorId = dispatch.reaction?.actorId ?? dispatch.owner?.actorId ?? null;
    if ( !actorId ) {
      rejected.push({...dispatch, ok: false, code: AUTOMATION_CODES.REACTION_ACTOR_MISSING});
      continue;
    }

    const resources = resourcesByActor[actorId] ?? [];
    // A cost worked out from this event (an Ioun Stone of Absorption's levels: costsAtEvent) is checked at that amount, as is
    // one read from its payer's own pools (`context.systemOf`: the reaction provider's, by Token id).
    const cost = costsAtEvent(dispatch.reaction?.cost ?? defaultReactionCost(), event, () => context.systemOf?.(dispatch.reaction?.tokenId) ?? null);
    const payment = cost ? resolvePaymentOptions({
      cost,
      resources,
      action: dispatch.reaction?.action ?? {},
      policies
    }) : {status: "unavailable", code: "EVENT_REQUIRED", options: [], failures: []};
    if ( payment.status !== "available" ) {
      rejected.push({
        ...dispatch,
        ok: false,
        code: AUTOMATION_CODES.REACTION_UNAVAILABLE,
        payment
      });
      continue;
    }
    // Nor one whose required resource choice (Eldritch Smite's Pact Magic slot, Shield's spell slot) it can't pay.
    const unpaid = unpaidRequiredChoice(dispatch.reaction?.action, resources, policies);
    if ( unpaid ) {
      rejected.push({...dispatch, ok: false, code: AUTOMATION_CODES.REACTION_UNAVAILABLE, payment: unpaid});
      continue;
    }
    // Nor a ward whose pool is empty (`rider.absorbFromPool`: Projected Ward's Arcane Ward at 0), which would take nothing.
    const ward = dispatch.reaction?.action?.rider?.absorbFromPool?.pool;
    const wardPayment = ward ? resolvePaymentOptions({cost: {allOf: [{capability: ward, amount: 1}]}, resources,
      action: dispatch.reaction.action, policies}) : null;
    if ( wardPayment && (wardPayment.status !== "available") ) {
      rejected.push({...dispatch, ok: false, code: AUTOMATION_CODES.REACTION_UNAVAILABLE, payment: wardPayment});
      continue;
    }

    windows.push({
      id: `reaction-window:${dispatch.triggerId}:${dispatch.eventId ?? "event"}`,
      triggerId: dispatch.triggerId,
      eventId: dispatch.eventId,
      actorId,
      tokenId: dispatch.reaction?.tokenId ?? dispatch.owner?.tokenId ?? null,
      actionId: dispatch.reaction?.actionId ?? null,
      actionRef: dispatch.reaction?.actionRef ?? dispatch.reaction?.action?.id ?? dispatch.reaction?.actionId ?? null,
      action: clonePlain(dispatch.reaction?.action ?? null),
      owner: clonePlain(dispatch.owner ?? null),
      reaction: clonePlain(dispatch.reaction ?? null),
      priority: dispatch.priority,
      payload: clonePlain(dispatch.payload) ?? {},
      paymentOptions: payment.options.map(option => clonePlain(option)),
      selectedPaymentOption: clonePlain(selectDefaultPaymentOption(payment.options)),
      event: clonePlain(event),
      metadata: clonePlain(dispatch.metadata ?? {})
    });
  }

  return {
    windows: windows.sort(byPriority),
    rejected
  };
}

/**
 * The payment of an Action's first required resource choice that `resources` can't pay (no slot left), with the choice's
 * label (`choiceLabel`), else null.
 * Only an active choice counts (one switched on by another choice, or by a predicate, is the user's to make).
 */
export function unpaidRequiredChoice(definition, resources, policies={}) {
  if ( !definition?.configuration?.length ) return null;
  const discovery = discoverActionConfigurationChoices({definition, resources, policies});
  if ( !discovery.ok ) return null;
  const request = discovery.requests.find(entry => (entry.type === "resource") && entry.required
    && (entry.payment?.status !== "available"));
  return request ? {...clonePlain(request.payment), choiceLabel: request.label ?? null} : null;
}

/* -------------------------------------------- */

export function matchAutomationEvent(match, event) {
  if ( match.type && match.type !== event.type ) return fail(AUTOMATION_CODES.TYPE_MISMATCH);
  if ( match.phase && match.phase !== event.phase ) return fail(AUTOMATION_CODES.PHASE_MISMATCH);
  if ( match.actorId && match.actorId !== primaryActorId(event) ) return fail(AUTOMATION_CODES.ACTOR_MISMATCH);
  if ( match.sourceActorId && match.sourceActorId !== event.source?.actorId ) {
    return fail(AUTOMATION_CODES.SOURCE_MISMATCH);
  }
  if ( match.sourceTokenId && match.sourceTokenId !== event.source?.tokenId ) {
    return fail(AUTOMATION_CODES.SOURCE_MISMATCH);
  }
  // Not its own Action (a Counterspell does not answer its caster's own spells, nor itself).
  if ( match.notSourceTokenId && (match.notSourceTokenId === event.source?.tokenId) ) {
    return fail(AUTOMATION_CODES.SOURCE_MISMATCH);
  }
  if ( match.targetActorId && !targetActorIds(event).has(match.targetActorId) ) {
    return fail(AUTOMATION_CODES.TARGET_MISMATCH);
  }
  if ( match.targetActorIdsAny?.length && !match.targetActorIdsAny.some(id => targetActorIds(event).has(id)) ) {
    return fail(AUTOMATION_CODES.TARGET_MISMATCH);
  }
  if ( match.targetActorIdsAll?.length && !match.targetActorIdsAll.every(id => targetActorIds(event).has(id)) ) {
    return fail(AUTOMATION_CODES.TARGET_MISMATCH);
  }
  // Token identity: unlinked Tokens of one base Actor share its id, so "an attack on me" matches the Token.
  if ( match.targetTokenId && !(event.targets ?? []).some(target => target?.tokenId === match.targetTokenId) ) {
    return fail(AUTOMATION_CODES.TARGET_MISMATCH);
  }

  const tags = new Set(event.tags ?? []);
  if ( match.tagsAny?.length && !match.tagsAny.some(tag => tags.has(tag)) ) {
    return fail(AUTOMATION_CODES.TAG_MISMATCH);
  }
  if ( match.tagsAll?.length && !match.tagsAll.every(tag => tags.has(tag)) ) {
    return fail(AUTOMATION_CODES.TAG_MISMATCH);
  }
  if ( match.notTagsAny?.length && match.notTagsAny.some(tag => tags.has(tag)) ) {
    return fail(AUTOMATION_CODES.TAG_MISMATCH);
  }

  return {ok: true, code: AUTOMATION_CODES.OK};
}

/* -------------------------------------------- */

function createDispatchPlan(trigger, event) {
  return {
    id: `dispatch:${trigger.id}:${event.id ?? event.type}`,
    triggerId: trigger.id,
    eventId: event.id,
    eventType: event.type,
    eventPhase: event.phase,
    kind: trigger.kind,
    priority: trigger.priority,
    once: trigger.once,
    owner: trigger.owner ? clonePlain(trigger.owner) : null,
    reaction: trigger.reaction ? clonePlain(trigger.reaction) : null,
    payload: clonePlain(trigger.payload) ?? {},
    metadata: clonePlain(trigger.metadata) ?? {}
  };
}

function normalizeEventMatcher(event, match) {
  const matcher = typeof event === "string" ? {type: event} : clonePlain(event) ?? {};
  return {...matcher, ...clonePlain(match)};
}

function normalizeReaction(reaction) {
  return {
    actorId: reaction.actorId ?? null,
    tokenId: reaction.tokenId ?? null,
    actionId: reaction.actionId ?? null,
    actionRef: reaction.actionRef ?? reaction.ref ?? reaction.action?.id ?? reaction.actionId ?? null,
    action: clonePlain(reaction.action ?? null),
    cost: reaction.cost ? clonePlain(reaction.cost) : defaultReactionCost(),
    chooser: clonePlain(reaction.chooser ?? reaction.authority ?? null) ?? null,
    metadata: clonePlain(reaction.metadata ?? {}) ?? {}
  };
}

function defaultReactionCost() {
  return {allOf: [{capability: ECONOMY_CAPABILITIES.REACTION, amount: 1}]};
}

function normalizeEntityRef(entity={}) {
  const data = entity && typeof entity === "object" ? entity : {};
  const ref = normalizeEntityRefString(entity);
  const parsed = parseEntityRef(ref);
  const actorId = data.actorId ?? data.actor?.id ?? (parsed.kind === ENTITY_REF_KINDS.ACTOR ? parsed.id : null);
  const tokenId = data.tokenId ?? data.token?.id ?? (parsed.kind === ENTITY_REF_KINDS.TOKEN ? parsed.id : null);

  return {
    ref,
    id: data.id ?? tokenId ?? actorId ?? parsed.id ?? null,
    actorId,
    tokenId,
    type: data.type ?? null,
    disposition: data.disposition ?? null,
    tags: uniqueStrings(data.tags ?? []),
    // Its public name, when its runtime gave one (never a hidden Token's): a reaction prompt says who did what.
    ...((typeof data.name === "string") && data.name ? {name: data.name} : {})
  };
}

function primaryActorId(event) {
  return event.actorId ?? event.source?.actorId ?? null;
}

function targetActorIds(event) {
  return new Set((event.targets ?? []).map(target => target.actorId).filter(Boolean));
}

function byPriority(a, b) {
  const priority = (a.priority ?? 100) - (b.priority ?? 100);
  if ( priority ) return priority;
  return String(a.triggerId).localeCompare(String(b.triggerId));
}

function rejected(trigger, event, code, reason=null) {
  return {
    ok: false,
    code,
    reason,
    triggerId: trigger.id,
    eventId: event?.id ?? null,
    eventType: event?.type ?? null
  };
}

function fail(code, reason=null) {
  return {ok: false, code, reason};
}

function uniqueStrings(values) {
  return [...new Set(values.filter(value => value != null).map(String))];
}
