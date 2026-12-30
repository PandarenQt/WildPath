import {clonePlain} from "./values.mjs";

export const TIMELINE_EVENT_TYPES = Object.freeze({
  COMBAT_START: "combatStart",
  COMBAT_END: "combatEnd",
  ROUND_START: "roundStart",
  ROUND_END: "roundEnd",
  TURN_START: "turnStart",
  TURN_END: "turnEnd",
  REST_START: "restStart",
  REST_COMPLETE: "restComplete"
});

export const DURATION_UNITS = Object.freeze({
  TURNS: "turns",
  ROUNDS: "rounds",
  COMBAT: "combat",
  SHORT_REST: "shortRest",
  LONG_REST: "longRest",
  PERMANENT: "permanent"
});

const SECONDS = Object.freeze({seconds: 1, second: 1, rounds: 6, round: 6, turns: 6, minutes: 60, minute: 60, hours: 3600, hour: 3600,
  days: 86400, day: 86400});

/** A duration's length in seconds (rounds are 6), or 0 when it has none or none known. */
export function durationSeconds(duration) {
  return (Number(duration?.value) || 0) * (SECONDS[String(duration?.units ?? "")] ?? 0);
}

/**
 * The seconds a running fight counts since `start` (timedStart, whose `combat` it is): 6 for each round, as turns move no world
 * time. 0 where they do (CONFIG.time). `context` is V14's expiry context, whose round may be another than the combat's.
 * With `byTurn` a round has passed only once the turn it began on comes again (`whose`, that turn's Combatant now, else its
 * place): for one that no event of a turn ends, which would else go as the round begins.
 */
export function fightSeconds(start, context=null, {byTurn=false, whose=null}={}, time=globalThis.CONFIG?.time) {
  const combat = start?.combat;
  if ( !combat?.started || !Number.isFinite(start.round) || time?.roundTime || time?.turnTime ) return 0;
  const told = (context?.combat?.id === combat.id) && Number.isFinite(context.round);
  const {round, turn} = told ? context : combat;
  const placed = whose ? (combat.turns ?? []).findIndex(({id}) => id === whose) : -1;
  const early = byTurn && ((turn ?? 0) < ((placed < 0) ? (start.turn ?? 0) : placed));
  return Math.max(round - start.round - (early ? 1 : 0), 0) * SECONDS.round;
}

export const DURATION_TICK_TIMING = Object.freeze({
  TURN_START: "turnStart",
  TURN_END: "turnEnd",
  ROUND_START: "roundStart",
  ROUND_END: "roundEnd"
});

/* -------------------------------------------- */

export function createCombatTimeline({id="combat", round=1, turn=0, combatants=[]}={}) {
  const normalized = combatants.map((combatant, index) => ({
    id: String(combatant.id ?? combatant.tokenId ?? index),
    actorId: combatant.actorId ?? combatant.actor?.id ?? null,
    tokenId: combatant.tokenId ?? combatant.token?.id ?? null,
    initiative: combatant.initiative ?? null,
    defeated: !!combatant.defeated,
    hidden: !!combatant.hidden,
    metadata: clonePlain(combatant.metadata ?? {})
  }));
  return {
    id,
    round: Math.max(Math.floor(Number(round) || 1), 1),
    turn: clampTurn(turn, normalized.length),
    combatants: normalized,
    eventIndex: 0
  };
}

/* -------------------------------------------- */

export function createDuration({
  id,
  unit=DURATION_UNITS.TURNS,
  remaining=1,
  tickOn=DURATION_TICK_TIMING.TURN_END,
  ownerId=null,
  sourceId=null,
  targetId=null,
  startsOn=null,
  metadata={}
}={}) {
  if ( !id ) throw new Error("Duration requires a stable id.");
  return {
    id: String(id),
    unit,
    remaining: Math.max(Math.floor(Number(remaining) || 0), 0),
    tickOn,
    ownerId,
    sourceId,
    targetId,
    startsOn: startsOn ? clonePlain(startsOn) : null,
    expired: unit !== DURATION_UNITS.PERMANENT && remaining <= 0,
    metadata: clonePlain(metadata)
  };
}

/* -------------------------------------------- */

export function updateDurationsForEvents(durations=[], events=[]) {
  let active = durations.map(duration => ({...duration, metadata: clonePlain(duration.metadata ?? {})}));
  const expired = [];
  for ( const event of events ) {
    const next = [];
    for ( const duration of active ) {
      const updated = tickDurationForEvent(duration, event);
      if ( updated.expired ) expired.push({...updated, expiredBy: clonePlain(event)});
      else next.push(updated);
    }
    active = next;
  }
  return {active, expired};
}

/* -------------------------------------------- */

export function tickDurationForEvent(duration, event) {
  if ( duration.expired || duration.unit === DURATION_UNITS.PERMANENT ) return clonePlain(duration);
  if ( duration.unit === DURATION_UNITS.COMBAT ) {
    return event.type === TIMELINE_EVENT_TYPES.COMBAT_END ? expire(duration) : clonePlain(duration);
  }
  if ( duration.unit === DURATION_UNITS.SHORT_REST ) {
    return isRestCompletion(event, DURATION_UNITS.SHORT_REST) || isRestCompletion(event, DURATION_UNITS.LONG_REST)
      ? expire(duration)
      : clonePlain(duration);
  }
  if ( duration.unit === DURATION_UNITS.LONG_REST ) {
    return isRestCompletion(event, DURATION_UNITS.LONG_REST) ? expire(duration) : clonePlain(duration);
  }
  if ( !durationTicksOnEvent(duration, event) ) return clonePlain(duration);
  const remaining = Math.max(duration.remaining - 1, 0);
  return remaining <= 0 ? expire({...duration, remaining}) : {...clonePlain(duration), remaining};
}

/* -------------------------------------------- */

function durationTicksOnEvent(duration, event) {
  if ( duration.tickOn !== event.type ) return false;
  if ( duration.unit === DURATION_UNITS.TURNS ) {
    return !duration.ownerId || duration.ownerId === event.combatantId || duration.ownerId === event.actorId;
  }
  if ( duration.unit === DURATION_UNITS.ROUNDS ) return true;
  return false;
}

function isRestCompletion(event, restType) {
  return event.type === TIMELINE_EVENT_TYPES.REST_COMPLETE && event.restType === restType;
}

function expire(duration) {
  return {...clonePlain(duration), remaining: 0, expired: true};
}

function clampTurn(turn, count) {
  if ( count <= 0 ) return 0;
  return Math.min(Math.max(Math.floor(Number(turn) || 0), 0), count - 1);
}
