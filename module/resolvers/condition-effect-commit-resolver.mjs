import {
  FOUNDRY_PERSISTENCE_CODES,
  createFoundryV14DocumentPersistenceAdapter
} from "../adapters/foundry-v14-persistence-adapter.mjs";
import {clampLevel, conditionEffectSourceKey, conditionSourceKey, normalizeExistingLevel} from "./effect-resolver.mjs";
import {collectionContents} from "../helpers/collections.mjs";
import {fightOf, heldTurn, startedCombats} from "../helpers/combat.mjs";
import {effectGiverActor, needsImmuneStatus} from "../helpers/effect-sources.mjs";
import {CUSTOM_EFFECT_CONTENT_KEYS} from "../helpers/action-definitions.mjs";
import {withOwed} from "../helpers/owed-levels.mjs";
import {clonePlain} from "../helpers/values.mjs";

/**
 * A deletion that is no ending of the effect (the rollback of the Action that made it, its replacement by another choice
 * of itself): the deleteActiveEffect hook sees the flag and runs none of its `effect.ended` Triggers.
 */
const NOT_ENDED = Object.freeze({wildpath: {ended: false}});

/**
 * An ending made inside a transaction (`deferEndings`): its `effect.ended` Triggers wait for the whole transaction
 * (endEffectsAfterCommit, the operation's afterCommit), so one rolled back, its effect restored, never ran them. The
 * active GM's hook skips such a deletion it made itself; one another client made runs there as before.
 * shortcut: a transaction another client commits (a rest on a Player's client) still runs them as the deletion lands,
 * so its rollback cannot take them back; send that client's endings to the GM after its commit if that shows in play.
 */
const ENDS_AFTER_COMMIT = Object.freeze({wildpath: {endsAfterCommit: true}});

export const CONDITION_EFFECT_COMMIT_CODES = Object.freeze({
  OK: "OK",
  INVALID_PLAN: "INVALID_PLAN",
  ACTOR_COMMIT_UNAVAILABLE: "ACTOR_COMMIT_UNAVAILABLE",
  EFFECT_NOT_FOUND: "EFFECT_NOT_FOUND",
  COMMIT_FAILED: "COMMIT_FAILED",
  ROLLBACK_FAILED: "ROLLBACK_FAILED"
});

/* -------------------------------------------- */

/**
 * `operation` (an Action's `{wildpath: {byAction: true}}`) rides on the effect it creates or updates, for the hooks that
 * answer them.
 */
export async function commitConditionEffectMutationPlan(actor, plan, {persistencePort=null, deferEndings=false, operation=null}={}) {
  if ( !actor || plan?.type !== "conditionEffect" || !plan.conditionId ) {
    return commitFailure(CONDITION_EFFECT_COMMIT_CODES.INVALID_PLAN, "Condition effect commit requires an Actor and conditionEffect plan.", plan);
  }

  // A creature immune to the condition (`ConditionImmunity`, one limited by `from` judged on the plan's giver) is
  // unaffected; removing one still works. A `suppressOnly` one lets it be given, to be suppressed (isSuppressed). So is
  // one given an effect that lasts only while it has such a condition (needsImmuneStatus).
  const giver = () => effectGiverActor({flags: {wildpath: {conditionEffect: plan}}});
  const immunities = (Number(plan.levels) > 0) ? actor.getConditionImmunities?.(giver, {giving: true}) ?? [] : [];
  if ( immunities.includes(plan.conditionId) || needsImmuneStatus(plan, immunities) ) {
    return {ok: true, code: CONDITION_EFFECT_COMMIT_CODES.OK, action: "immune", conditionId: plan.conditionId, immune: true,
      before: null, after: null, effectId: null};
  }

  const persistence = withOperation(persistencePort ?? createFoundryV14DocumentPersistenceAdapter(), operation);
  // What an every-instance removal deleted before a later delete failed: a failed commit gets no rollback, so it is
  // brought back here.
  const removed = [];
  try {
    const beforeEffect = findConditionEffect(actor, plan);
    const before = snapshotConditionEffect(beforeEffect);
    // A removal naming no instance (a cure, the sheet's toggle) ends every source's (Q19 (b)); rollback brings each back.
    const others = (plan.allInstances && (Number(plan.levels) < 0))
      ? conditionInstances(actor, plan.conditionId).filter(effect => effect !== beforeEffect) : [];
    const alsoRemoved = others.map(snapshotConditionEffect);
    const ending = deferEndings ? ENDS_AFTER_COMMIT : {};
    const afterEffect = await applyConditionDelta(actor, plan, beforeEffect, persistence, ending);
    if ( others.length && before ) removed.push(before);
    for ( const [index, effect] of others.entries() ) {
      await deleteConditionEffect(effect, persistence, ending);
      removed.push(alsoRemoved[index]);
    }
    // The effects this delta ended (none replaced: that is no ending), for endEffectsAfterCommit.
    const ended = deferEndings ? [...((beforeEffect && !afterEffect) ? [beforeEffect] : []), ...others] : [];
    return {
      ok: true,
      code: CONDITION_EFFECT_COMMIT_CODES.OK,
      action: plan.action,
      conditionId: plan.conditionId,
      before,
      ...(alsoRemoved.length ? {alsoRemoved} : {}),
      after: snapshotConditionEffect(afterEffect),
      effectId: afterEffect?.id ?? beforeEffect?.id ?? null,
      ...(ended.length ? {ended} : {})
    };
  } catch (error) {
    for ( const snapshot of removed ) await restoreConditionEffectSnapshot(actor, snapshot, persistence).catch(() => false);
    return commitFailure(CONDITION_EFFECT_COMMIT_CODES.COMMIT_FAILED, error?.message ?? String(error), plan);
  }
}

/** `persistence` whose creations and updates carry `operation` too. */
function withOperation(persistence, operation) {
  if ( !operation ) return persistence;
  return Object.assign(Object.create(persistence), {
    createEmbeddedDocuments: options => persistence.createEmbeddedDocuments({...options, operation: {...operation, ...(options.operation ?? {})}}),
    updateDocument: options => persistence.updateDocument({...options, operation: {...operation, ...(options.operation ?? {})}})
  });
}

/* -------------------------------------------- */

/** Once its transaction has committed: the `effect.ended` Actions of the effects a deferred commit ended (its `ended`). */
export function endEffectsAfterCommit(commitResult) {
  for ( const effect of commitResult?.ended ?? [] ) {
    globalThis.game?.wildpath?.automation?.onEffectDeleted?.(effect, {})
      ?.catch?.(error => console.warn("Wild Path | An ended effect's Actions failed", error));
  }
}

/* -------------------------------------------- */

export async function rollbackConditionEffectMutationPlan(actor, plan, _mutationPlan=null, commitResult=null, {persistencePort=null}={}) {
  if ( !commitResult || commitResult.ok === false ) return false;

  const persistence = persistencePort ?? createFoundryV14DocumentPersistenceAdapter();
  try {
    for ( const snapshot of commitResult.alsoRemoved ?? [] ) await restoreConditionEffectSnapshot(actor, snapshot, persistence);
    if ( commitResult.before ) {
      // A replacement (another choice of a custom effect: a different id) is removed before the original comes back.
      if ( commitResult.after?.id && (commitResult.after.id !== commitResult.before.id) ) {
        const replacement = findConditionEffect(actor, commitResult.after);
        if ( replacement ) await deleteConditionEffect(replacement, persistence, NOT_ENDED);
      }
      return await restoreConditionEffectSnapshot(actor, commitResult.before, persistence);
    }

    // By its own id only: once it is gone, another source's instance of that condition is not the one to delete (Q19).
    const created = commitResult.after ? findConditionEffect(actor, {id: commitResult.after.id, uuid: commitResult.after.uuid}) : null;
    if ( created ) await deleteConditionEffect(created, persistence, NOT_ENDED);
    return true;
  } catch (_error) {
    return false;
  }
}

/* -------------------------------------------- */

async function applyConditionDelta(actor, plan, existingEffect, persistence, ending={}) {
  const levels = Number(plan.levels ?? 0);
  if ( !Number.isFinite(levels) || !Number.isInteger(levels) ) {
    throw new Error("Condition effect level delta must be a finite integer.");
  }

  if ( plan.stacking ) return applyStackingConditionDelta(actor, plan, existingEffect, levels, persistence, ending);
  return applyBinaryConditionDelta(actor, plan, existingEffect, levels, persistence, ending);
}

async function applyBinaryConditionDelta(actor, plan, existingEffect, levels, persistence, ending) {
  if ( levels <= 0 ) {
    if ( existingEffect ) await deleteConditionEffect(existingEffect, persistence, ending);
    return null;
  }

  // Another choice of the same custom effect (Elemental Affinity's Cold after its Fire, Hex's ability) replaces it; the
  // same one again refreshes it. Replaced rather than updated: a player may not write an effect's rules. So does another
  // option's statuses on it (a Rage with Bear after one with Eagle), and another value of a content key (Magic Weapon on
  // another weapon; an effect committed before the key reached its definition).
  const stored = existingEffect?.flags?.wildpath?.conditionEffect?.definition;
  const same = key => JSON.stringify(stored[key] ?? []) === JSON.stringify(plan.definition[key] ?? []);
  // The new one first: if it can't be made, the old one stays.
  if ( existingEffect && plan.definition?.custom && stored && ((stored.name !== plan.definition.name)
    || !["ruleElements", "statuses", ...CUSTOM_EFFECT_CONTENT_KEYS].every(same)) ) {
    const replacement = await createConditionEffect(actor, plan, null, persistence);
    await deleteConditionEffect(existingEffect, persistence, NOT_ENDED);
    return replacement;
  }
  const effect = existingEffect ?? await createConditionEffect(actor, plan, null, persistence);
  if ( existingEffect && effect && shouldPersistLifecycleMetadata(plan) ) {
    // Its `time.elapsed` Triggers count from now too (a Death Dog's 24 hours).
    const clocks = Object.keys(effect.flags?.wildpath?.elapsed ?? {}).map(key => [`flags.wildpath.elapsed.${key}`, 0]);
    await updateConditionEffect(effect, {...lifecycleUpdates(plan, null, actor), ...Object.fromEntries(clocks)}, persistence);
  }
  return effect;
}

async function applyStackingConditionDelta(actor, plan, existingEffect, levels, persistence, ending) {
  if ( existingEffect ) {
    const current = normalizeExistingLevel(existingEffect.system?.level ?? existingEffect.level ?? 1);
    const rawLevel = current + levels;
    if ( rawLevel <= 0 ) {
      await deleteConditionEffect(existingEffect, persistence, ending);
      return null;
    }

    const level = clampLevel(rawLevel, plan.maxLevel);
    await updateConditionEffect(existingEffect, conditionEffectUpdates(plan, level, actor, existingEffect), persistence);
    return existingEffect;
  }

  if ( levels <= 0 ) return null;
  const level = clampLevel(levels, plan.maxLevel);
  return createConditionEffect(actor, plan, level, persistence);
}

async function createConditionEffect(actor, plan, level, persistence) {
  // Another source's instance already there (Q19): V14's toggleStatusEffect creates nothing while one exists, so this one
  // is created directly, with that instance's status data (its rules: Burning's Trigger).
  const sibling = plan.definition?.custom ? null : conditionInstances(actor, plan.conditionId)[0];
  const data = plan.definition?.custom ? customEffectDocumentData(plan, level, actor) : conditionEffectDocumentData(plan, level, sibling, actor);
  if ( !plan.definition?.custom && !sibling && (typeof actor.toggleStatusEffect === "function") ) {
    const toggle = await persistence.toggleStatusEffect({
      actor,
      actorRef: actor?.uuid ?? (actor?.id ? `actor:${actor.id}` : null),
      statusId: plan.conditionId,
      active: true,
      metadata: {
        resolver: "ConditionEffectCommitResolver",
        mutationPlan: plan
      }
    });
    if ( toggle?.ok === false && toggle.code !== FOUNDRY_PERSISTENCE_CODES.UNSUPPORTED_OPERATION ) {
      throw new Error(toggle.reason ?? toggle.code ?? "Actor status toggle failed.");
    }
    // V14 answers `true` for a single-status effect of that status already there (not a condition instance): created below.
    const effect = (toggle?.ok && (typeof toggle.result === "object")) ? toggle.result : null;
    if ( effect ) {
      await updateConditionEffect(effect, conditionEffectUpdates(plan, level, actor), persistence);
      return effect;
    }
  }

  const created = await persistence.createEmbeddedDocuments({
    actor,
    actorRef: actor?.uuid ?? (actor?.id ? `actor:${actor.id}` : null),
    embeddedName: "ActiveEffect",
    documents: [data],
    metadata: {
      resolver: "ConditionEffectCommitResolver",
      mutationPlan: plan
    }
  });
  if ( created?.ok === false ) {
    throw new Error(created.reason ?? created.code ?? "Actor cannot create condition ActiveEffects.");
  }
  return collectionContents(created?.result ?? created)[0] ?? null;
}

async function updateConditionEffect(effect, updates, persistence) {
  if ( !effect || !Object.keys(updates ?? {}).length ) return effect;
  // An effect given again lasts from now: V14 sets a start only as it creates one.
  const combat = fightOf(effect.parent);
  if ( updates.duration && !updates.start ) updates = {...updates, start: combat ? startOn({combat, combatant: combat.combatant}, combat.round) : startOn({}, null)};
  const updated = await persistence.updateDocument({
    document: effect,
    documentRef: effect.uuid ?? effect.id ?? null,
    updates,
    metadata: {
      resolver: "ConditionEffectCommitResolver",
      effectId: effect.id ?? null
    }
  });
  if ( updated?.ok === false ) throw new Error(updated.reason ?? updated.code ?? "ActiveEffect cannot be updated.");
  return effect;
}

async function deleteConditionEffect(effect, persistence, operation={}) {
  const deleted = await persistence.deleteDocument({
    document: effect,
    documentRef: effect.uuid ?? effect.id ?? null,
    operation,
    metadata: {
      resolver: "ConditionEffectCommitResolver",
      effectId: effect.id ?? null
    }
  });
  if ( deleted?.ok === false ) throw new Error(deleted.reason ?? deleted.code ?? "ActiveEffect cannot be deleted.");
  return true;
}

async function restoreConditionEffectSnapshot(actor, snapshot, persistence) {
  // By its own id only: another source's instance of that condition is not the one to restore (Q19).
  const existing = findConditionEffect(actor, {id: snapshot.id, uuid: snapshot.uuid});
  if ( existing ) {
    const updates = restoreUpdatesFromSnapshot(snapshot);
    // An update merges into the flags, so levels owed since would stay owed.
    if ( existing.flags?.wildpath?.owedLevels && !updates.flags?.wildpath?.owedLevels ) updates["flags.wildpath.owedLevels"] = [];
    await updateConditionEffect(existing, updates, persistence);
    return true;
  }

  const created = await persistence.createEmbeddedDocuments({
    actor,
    actorRef: actor?.uuid ?? (actor?.id ? `actor:${actor.id}` : null),
    embeddedName: "ActiveEffect",
    documents: [clonePlain(snapshot.data)],
    // Told apart on create by every client (the runtime's status watcher): a restore is no new effect, and changes nothing.
    operation: {wildpath: {rollback: true}},
    metadata: {
      resolver: "ConditionEffectCommitResolver",
      rollback: true
    }
  });
  return created !== false && created?.ok !== false;
}

function conditionEffectDocumentData(plan, level, sibling=null, actor=null) {
  const own = sibling ? (sibling.toObject?.() ?? sibling) : null;
  const data = {
    type: "condition",
    name: own?.name ?? conditionDisplayName(plan, level),
    img: own?.img ?? plan.definition?.img ?? undefined,
    statuses: [plan.conditionId],
    system: {
      ...(clonePlain(own?.system) ?? {}),
      type: plan.conditionId,
      level: plan.stacking ? level : null
    }
  };
  const updates = conditionEffectUpdates(plan, level, actor);
  applyUpdatesToData(data, updates);
  return pruneUndefined(data);
}

/**
 * A custom effect (an Action's buff or debuff): an ordinary effect carrying its rules, known by its status id. V14
 * runs its duration, started on the source's combatant (effectStart).
 */
function customEffectDocumentData(plan, level, actor=null) {
  const definition = plan.definition ?? {};
  // A separate effect's rules count beside every rule already on the creature (a second Dash, a drain from another
  // Action reusing a rule id), since Modifiers sharing an id count once: each taken id gets the next free ":N".
  const taken = new Set(definition.separate ? collectionContents(actor?.effects ?? [])
    .flatMap(effect => effect.system?.ruleElements ?? []).map(rule => rule?.id) : []);
  const freeId = id => {
    let copy = 2;
    while ( taken.has(`${id}:${copy}`) ) copy++;
    return `${id}:${copy}`;
  };
  const ruleElements = clonePlain(definition.ruleElements ?? []).map(rule => (taken.has(rule.id) ? {...rule, id: freeId(rule.id)} : rule));
  const data = {
    type: "effect",
    name: definition.name ?? plan.conditionId,
    img: definition.img ?? undefined,
    // Its own status, and any it also gives while it lasts (an option chosen as Rage starts: `rage-eagle`).
    statuses: [...new Set([plan.conditionId, ...(definition.statuses ?? [])])],
    // One that counts down keeps its count (Mirror Image's three duplicates).
    system: {ruleElements, ...((plan.stacking && (level > 0)) ? {level} : {})}
  };
  const start = effectStart(plan, actor);
  if ( start ) data.start = start;
  applyUpdatesToData(data, lifecycleUpdates(plan, level, actor));
  data.flags.wildpath.conditionEffect.definition = clonePlain(definition);
  return pruneUndefined(data);
}

/** How long a plan's effect lasts: its own, or its custom definition's (a custom effect's plan carries it only there). */
const durationOf = plan => plan.duration ?? (plan.definition?.custom ? plan.definition.duration : null) ?? null;

/** An expiry naming whose next turn it is: its source's or its bearer's. */
const NAMED_EXPIRY = /^(source|target)Turn(Start|End)$/;

/**
 * The V14 effect start of a plan's effect on `actor`, or null for V14's own (the running turn's Combatant in the combat
 * this client looks at). It is on the Combatant whose turn ends it: a named expiry's source or bearer; the running turn's
 * own for "this turn" (0 turns: a reaction's, on another's turn); else, for a custom effect, its source's; else the
 * running turn's own in its bearer's fight.
 * V14 counts whole rounds from `start.round`, so a creature named while its turn is still to come this round starts the
 * round before: its next turn is this round's, not the next round's. One waiting while an ally took over (heldTurn) has had
 * this round's turn start, but its turn end is still to come.
 */
export function effectStart(plan, actor) {
  const duration = durationOf(plan);
  const named = NAMED_EXPIRY.exec(String(duration?.expiry ?? ""));
  const thisTurn = !named && (duration?.units === "turns") && (Number(duration.value) === 0);
  const bearer = placeInFight({tokenId: actor?.token?.id, actorId: actor?.token ? null : actor?.id, uuid: actor?.uuid});
  const source = (named || plan.definition?.custom) ? placeInFight(plan.source) : null;
  const running = place => (place?.combat.combatant ? {combat: place.combat, combatant: place.combat.combatant} : null);
  const place = ((named?.[1] === "target") ? bearer : ((thisTurn ? running(source) : null) ?? source)) ?? running(bearer);
  if ( !place ) return null;
  const {combat, combatant} = place;
  const pending = named && ((combat.turns ?? []).findIndex(entry => entry.id === combatant.id) > (combat.turn ?? 0))
    && !((named[2] === "Start") && heldTurn(combatant, combat.round));
  return startOn(place, pending ? Math.max((combat.round ?? 0) - 1, 0) : (combat.round ?? null));
}

/**
 * A V14 effect start on a Combatant of a combat: the whole record, as `ActiveEffect.getEffectStart` gives it. V14 validates
 * `start.time` when the effect is built (before `_preCreate` fills it), and honours `start.combatant` only while
 * `start.combat` names the running combat (else it uses the bearer's).
 */
function startOn({combat=null, combatant=null}={}, round) {
  return {time: globalThis.game?.time?.worldTime ?? 0, combat: combat?.id ?? null, combatant: combatant?.id ?? null,
    initiative: combatant?.initiative ?? null, round: round ?? null, turn: combat?.turn ?? null};
}

/**
 * A creature's Combatant and its started combat, whichever fight this client looks at (by Token, then by Actor). A
 * creature with none of its own that a combatant controls (`companion.controllers`: an Arcane Eye, a spectral pack, Q32's
 * scope) takes its turns on its controller's (documents/combat.mjs gives its movement back then), so its controller's: what it gives itself
 * "until the end of the turn" (an Arcane Eye's Move) ends as that turn does, not never.
 */
function placeInFight(source) {
  if ( !source ) return null;
  const places = startedCombats().flatMap(combat => collectionContents(combat.combatants).map(combatant => ({combat, combatant})));
  const own = places.find(({combatant}) => source.tokenId && (combatant.tokenId === source.tokenId))
    // Another unlinked Token of the same Actor is another creature.
    ?? places.find(({combatant}) => source.actorId && (combatant.actorId === source.actorId)
      && !(source.tokenId && (combatant.token?.actorLink === false)));
  if ( own ) return own;
  const controllers = ((typeof source.uuid === "string") ? globalThis.fromUuidSync?.(source.uuid) : null)?.system?.companion?.controllers ?? [];
  return controllers.length ? (places.find(({combatant}) => controllers.includes(combatant.actor?.uuid)) ?? null) : null;
}

function conditionEffectUpdates(plan, level, actor, existing=null) {
  // Levels it owes to another effect (owed-levels.mjs): those it really gained.
  const gained = level - (existing ? normalizeExistingLevel(existing.system?.level ?? existing.level ?? 1) : 0);
  return {
    ...((plan.stacking && plan.metadata?.owedTo && (gained > 0)) ? {"flags.wildpath.owedLevels": withOwed(existing, plan.metadata.owedTo, gained)} : {}),
    ...(plan.stacking ? {
      "system.level": level,
      name: conditionDisplayName(plan, level)
    } : {}),
    ...lifecycleUpdates(plan, level, actor)
  };
}

function lifecycleUpdates(plan, level, actor) {
  return {
    ...(durationOf(plan) ? nativeDuration(plan, actor) : {}),
    ...(plan.originRef ? {origin: plan.originRef} : {}),
    ...(shouldPersistLifecycleMetadata(plan) ? {
      "flags.wildpath.conditionEffect": {
        conditionId: plan.conditionId,
        level,
        duration: clonePlain(plan.duration) ?? null,
        concentration: clonePlain(plan.concentration) ?? null,
        sourceRef: plan.sourceRef ?? null,
        originRef: plan.originRef ?? null,
        metadata: clonePlain(plan.metadata) ?? {}
      }
    } : {})
  };
}

/**
 * The V14 duration shown on the effect. The lifecycle ends a condition by its flag's duration, whose expiry may name
 * whose turn ("sourceTurnStart": until the start of the source's next turn, Stunning Strike); V14 knows only
 * `turnStart`/`turnEnd`, started on that creature's Combatant.
 */
function nativeDuration(plan, actor) {
  const duration = clonePlain(durationOf(plan));
  const named = NAMED_EXPIRY.exec(String(duration.expiry ?? ""));
  const start = effectStart(plan, actor);
  return {duration: named ? {...duration, expiry: `turn${named[2]}`} : duration, ...(start ? {start} : {})};
}

function shouldPersistLifecycleMetadata(plan) {
  return !!(plan.definition?.custom || plan.duration || plan.concentration || plan.sourceRef || plan.originRef
    || Object.keys(plan.metadata ?? {}).length);
}

function conditionDisplayName(plan, level) {
  const label = plan.definition?.name ?? plan.conditionId;
  // Foundry translates a name that is a language key alone, not one with a level after it.
  return plan.stacking && level != null ? `${globalThis.game?.i18n?.localize?.(label) ?? label} (${level})` : label;
}

function restoreUpdatesFromSnapshot(snapshot) {
  const data = clonePlain(snapshot.data) ?? {};
  delete data.id;
  delete data._id;
  delete data.uuid;
  return data;
}

function snapshotConditionEffect(effect) {
  if ( !effect ) return null;
  const data = effect.toObject ? effect.toObject() : {
    id: effect.id ?? null,
    uuid: effect.uuid ?? null,
    type: effect.type ?? "condition",
    name: effect.name ?? null,
    img: effect.img ?? null,
    statuses: collectionContents(effect.statuses),
    system: clonePlain(effect.system) ?? {},
    duration: clonePlain(effect.duration) ?? null,
    origin: effect.origin ?? null,
    flags: clonePlain(effect.flags) ?? {}
  };
  return {
    id: effect.id ?? data._id ?? data.id ?? null,
    uuid: effect.uuid ?? data.uuid ?? null,
    conditionId: effect.system?.type ?? data.system?.type ?? effect.conditionId ?? data.conditionId ?? null,
    data: clonePlain(data)
  };
}

/** The creature's instances of a condition, one per source (Q19). */
function conditionInstances(actor, conditionId) {
  return collectionContents(actor?.effects ?? []).filter(effect => (effect.type === "condition") && (effect.system?.type === conditionId));
}

function findConditionEffect(actor, planOrSnapshot) {
  const conditionId = planOrSnapshot?.conditionId ?? planOrSnapshot?.data?.system?.type ?? null;
  // A removal naming its instance (`metadata.effectId`: an Escape's hold) ends that one or, once gone, none.
  const instance = (planOrSnapshot?.type === "conditionEffect") ? (planOrSnapshot.metadata?.effectId ?? null) : null;
  const id = instance ?? planOrSnapshot?.existingEffectId ?? planOrSnapshot?.id ?? planOrSnapshot?.data?._id ?? planOrSnapshot?.data?.id ?? null;
  const uuid = planOrSnapshot?.existingEffectUuid ?? planOrSnapshot?.uuid ?? planOrSnapshot?.data?.uuid ?? null;
  const effects = collectionContents(actor?.effects ?? []);
  // The effect a plan names comes first: another of its status earlier in the list (a first Dash) is not the one meant.
  const named = effects.find(effect => (id && (effect.id === id || effect._id === id)) || (uuid && !instance && effect.uuid === uuid));
  if ( named || instance ) return named ?? null;
  // A non-stacking condition applied is its own source's instance (Q19): another source's, or the GM's, is left beside it.
  const source = ((planOrSnapshot?.type === "conditionEffect") && !planOrSnapshot.stacking && !planOrSnapshot.definition?.custom
    && (Number(planOrSnapshot.levels) > 0))
    ? conditionSourceKey({actionDefinitionId: planOrSnapshot.metadata?.actionDefinitionId, sourceRef: planOrSnapshot.sourceRef}) : null;
  return effects.find(effect => {
    if ( conditionId && (effect.type === "condition") && (effect.system?.type === conditionId) ) {
      return !source || (conditionEffectSourceKey(effect) === source);
    }
    // A custom effect is matched by the status id it was created with, so applying it again refreshes it; a separate
    // one (a second Dash) is new each time.
    // One that replaces its giver's earlier copies is each giver's own, so another giver's copy is left beside it (Q64).
    return !!conditionId && !planOrSnapshot?.definition?.separate && (effect.flags?.wildpath?.conditionEffect?.definition?.custom === true)
      && (effect.flags.wildpath.conditionEffect.conditionId === conditionId)
      && (!planOrSnapshot?.definition?.replacesEarlier || (effect.flags.wildpath.conditionEffect.sourceRef === (planOrSnapshot.sourceRef ?? null)));
  }) ?? null;
}

function applyUpdatesToData(data, updates) {
  for ( const [path, value] of Object.entries(updates ?? {}) ) {
    if ( !path.includes(".") ) {
      data[path] = clonePlain(value);
      continue;
    }

    const parts = path.split(".");
    let cursor = data;
    for ( const part of parts.slice(0, -1) ) {
      cursor[part] ??= {};
      cursor = cursor[part];
    }
    cursor[parts.at(-1)] = clonePlain(value);
  }
}

function pruneUndefined(value) {
  if ( Array.isArray(value) ) return value.map(pruneUndefined);
  if ( !value || typeof value !== "object" ) return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([_key, entry]) => entry !== undefined)
    .map(([key, entry]) => [key, pruneUndefined(entry)]));
}

function commitFailure(code, reason, plan) {
  return {
    ok: false,
    code,
    reason,
    action: plan?.action ?? null,
    conditionId: plan?.conditionId ?? null,
    before: null,
    after: null,
    effectId: null
  };
}
