import {collectionContents} from "./collections.mjs";
import {ENTITY_REF_KINDS, parseEntityRef} from "./entity-refs.mjs";

/**
 * A rule's related creatures (docs/architecture/rule-elements.md "Related creatures"): the creature that gave the effect
 * carrying the rule (`giver`), the creature that summoned the rule's own creature (`summoner`), the one it rides (`mount`)
 * and, in an attack's context only, the creature it attacks (`target`) and the one attacking (`attacker`). The other way
 * round: those that ride it (`rider`), that it summoned (`summon`) and that it controls (`companion`, never a summon); the
 * ones that control it (`controller`); those a bond ties to it (`bonded`); and the one whose aura gives it the rule (`bearer`).
 * Predicates (`related`) and ValueExpressions (`type: "related"`) read them in every rule, so a rule can depend on another
 * creature's features, statuses, pools or statistics without a lookup of its own. Of several (two summons) a predicate asks
 * for any one, and a value reads the first. This module imports no rules code: predicates.mjs reads it.
 */
export const RELATED_CREATURES = Object.freeze(["giver", "summoner", "mount", "target", "attacker", "rider", "summon", "controller", "companion",
  "bonded", "bearer"]);
/** The related creatures an automatic Trigger can act as (`actsFor`): a mount and an attack's creatures are no rule's own. */
export const ACTING_CREATURES = Object.freeze(["giver", "summoner", "bearer"]);

/** Sorts a creature's players: whoever has it as their own character first, so of several who own it that one is asked. */
export const ownCharacterFirst = actor => (a, b) => Number(b.character?.id === actor.id) - Number(a.character?.id === actor.id);

/**
 * What an effect's source ref names, or null: an Actor for a WildPath creature ref (`actor:<id>`, or `token:<id>` /
 * `token:<scene>.<id>` on any Scene, an unlinked Token's own Actor), else the document its uuid names (`uuid:` optional).
 */
export function sourceRefDocument(ref, {fromUuidSync=globalThis.fromUuidSync, game=globalThis.game}={}) {
  const parsed = parseEntityRef(String(ref ?? ""));
  if ( parsed.kind === ENTITY_REF_KINDS.ACTOR ) return collectionContents(game?.actors).find(actor => actor?.id === parsed.id) ?? null;
  if ( parsed.kind === ENTITY_REF_KINDS.TOKEN ) return collectionContents(game?.scenes)
    .filter(scene => !parsed.scope || (scene.id === parsed.scope))
    .flatMap(scene => collectionContents(scene.tokens)).find(token => token?.id === parsed.id)?.actor ?? null;
  const uuid = (parsed.kind === ENTITY_REF_KINDS.UUID) ? parsed.key : String(ref ?? "").trim();
  return uuid ? (fromUuidSync?.(uuid) ?? null) : null;
}

/**
 * The Actor that gave `effect` (its `sourceRef`: an Actor, or a Token or Item of one), or null: what an effect's values
 * are worked out from when they are its giver's (Bardic Inspiration's die by its bard's level). Its `originRef` (the
 * giving Action, an Item of its giver) when the Token its `sourceRef` names is gone. An Item binding's giver is its
 * creator (`enchantment.creatorRef`: an infusion's artificer), as its Actions' `fromSource` DC reads it.
 */
export function effectGiverActor(effect, fromUuidSync=globalThis.fromUuidSync, game=globalThis.game) {
  const flag = effect?.flags?.wildpath?.conditionEffect ?? {};
  const giver = sourceRefDocument(flag.sourceRef ?? effect?.flags?.wildpath?.enchantment?.creatorRef, {fromUuidSync, game})
    ?? (flag.originRef ? sourceRefDocument(flag.originRef, {fromUuidSync, game}) : null);
  return (giver?.documentName === "Actor") ? giver : giver?.actor ?? giver?.parent ?? null;
}

/**
 * The uuid of the creature that summoned `token`'s creature, or null: its summon link (`flags.wildpath.summon.casterUuid`,
 * written by the summons adapter), the one place a Token's link is read. Callers holding the Token compare it (an aura sparing its
 * summoner, a Life Bond's steed); summonerOf resolves it for a creature.
 */
export const summonerUuid = token => token?.flags?.wildpath?.summon?.casterUuid || null;

/**
 * The Actor that summoned `actor`, or null: the one its Token's summon link names (summonerUuid). An unlinked Token's Actor
 * reads its own Token; a linked Actor its Tokens on any Scene. A creature placed by hand names nobody.
 */
export function summonerOf(actor, {fromUuidSync=globalThis.fromUuidSync, game=globalThis.game}={}) {
  return summonerFromToken(summonTokenOf(actor, game), fromUuidSync);
}

/**
 * The characters a player owns: the party (resting, encounter budgets and XP, Bastion turns, crafting, Heroic Inspiration
 * payers, the `party-size` value). A summoned creature is never one, a copy of a character included (Q137 (f)).
 */
export function partyMembers(actors=[]) {
  return [...actors].filter(actor => (actor?.type === "character") && actor.hasPlayerOwner && (actor.system?.companion?.kind !== "summon"));
}

/** The Tokens of `actor`: an unlinked Token's Actor's own, else every Token linked to it on any Scene. None is asked for its Actor. */
export function tokensOf(actor, game=globalThis.game) {
  if ( actor.token ) return [actor.token];
  return collectionContents(game?.scenes).flatMap(scene => collectionContents(scene.tokens))
    .filter(token => token?.actorLink && (token.actorId === actor.id));
}

/** The Token of `actor` carrying a summon link, or null: an unlinked Token's Actor its own Token, a linked Actor its Tokens on any Scene. */
export function summonTokenOf(actor, game=globalThis.game) {
  return actor ? (tokensOf(actor, game).find(summonerUuid) ?? null) : null;
}

/** The Actor `actor`'s Token rides (`flags.wildpath.mount`, foundry-v14-mounts), on any Scene, or null. */
function mountedOn(actor, game) {
  return tokensOf(actor, game).map(token => token.parent?.tokens?.get?.(token.flags?.wildpath?.mount)?.actor).find(Boolean) ?? null;
}

/**
 * The uuids of the creatures that control `token`'s (`system.companion.controllers`). One V14 has not built yet
 * (`isLazyDelta`) is read from its stored data: asking every Token of the world for its Actor builds them all at once.
 */
export function controllersOfToken(token) {
  if ( !token?.isLazyDelta ) return token?.actor?.system?.companion?.controllers ?? [];
  return token._source?.delta?.system?.companion?.controllers ?? token.baseActor?.system?.companion?.controllers ?? [];
}

/** The Actor a Token's summon link names (summonerUuid: an Actor, or a Token standing for one), or null. */
export function summonerFromToken(token, fromUuidSync=globalThis.fromUuidSync) {
  const uuid = summonerUuid(token);
  const caster = uuid ? (fromUuidSync?.(uuid) ?? null) : null;
  return (caster?.documentName === "Token") ? caster.actor ?? null : caster;
}

/**
 * The effect carrying a rule, as its context names it: the Trigger's `owner` or an Actor rule's `effect`, else the rule's `source` (its document's
 * uuid, or `{uuid}` as an Actor's rules name their Item or effect). Null when that is no effect with a WildPath flag.
 */
function carryingEffect(context, fromUuidSync) {
  const isEffect = document => Boolean(document?.flags?.wildpath?.conditionEffect ?? document?.flags?.wildpath?.enchantment);
  const carrier = [context?.owner, context?.effect].find(isEffect);
  if ( carrier ) return carrier;
  const source = context?.source ?? context?.ruleElement?.source;
  // A Modifier a rule element emits names its rule as source, the rule's own source as `parent`.
  const uuid = (typeof source === "string") ? source : source?.uuid ?? source?.parent?.uuid;
  if ( !uuid || (typeof uuid !== "string") ) return null;
  const document = fromUuidSync?.(uuid) ?? null;
  return isEffect(document) ? document : null;
}

/** The creatures riding `actor` (their Tokens' `flags.wildpath.mount` names one of its own), on any Scene. */
const ridersOf = (actor, game) => tokensOf(actor, game).flatMap(token => collectionContents(token.parent?.tokens)
  .filter(other => token.id && (other.flags?.wildpath?.mount === token.id)).map(other => other.actor));

/** The creatures `actor` summoned: those whose Token's summon link names it, or a Token of it. */
function summonsOf(actor, game) {
  const own = new Set([actor.uuid, ...tokensOf(actor, game).map(token => token.uuid)].filter(Boolean));
  return collectionContents(game?.scenes).flatMap(scene => collectionContents(scene.tokens))
    .filter(token => own.has(summonerUuid(token))).map(token => token.actor);
}

/**
 * The creatures `actor` controls that are no summons (`system.companion`): unlinked Tokens as themselves, and the world's
 * Actors, but one whose unlinked Tokens are such copies of it.
 */
export function companionsOf(actor, game=globalThis.game) {
  if ( !actor?.uuid ) return [];
  const placed = collectionContents(game?.scenes).flatMap(scene => collectionContents(scene.tokens))
    .filter(token => !token.actorLink && controllersOfToken(token).includes(actor.uuid)).map(token => token.actor);
  const copied = new Set(placed.map(creature => creature?.token?.actorId));
  return [...placed, ...collectionContents(game?.actors).filter(creature => !copied.has(creature.id)
    && creature.system?.companion?.controllers?.includes(actor.uuid))].filter(creature => creature && (creature.system?.companion?.kind !== "summon"));
}

/** Whether an effect is a bond (`metadata.bond`) between its creature and the one that gave it. */
const isBond = effect => !effect?.disabled && (effect?.flags?.wildpath?.conditionEffect?.metadata?.bond === true);

/** The creatures a bond ties to `actor`: those that gave it one, and those that bear one from it. */
function bondedTo(actor, {fromUuidSync, game}) {
  const givers = collectionContents(actor.effects).filter(isBond).map(effect => effectGiverActor(effect, fromUuidSync, game));
  const gives = effect => isBond(effect) && (effectGiverActor(effect, fromUuidSync, game)?.uuid === actor.uuid);
  // One V14 has not built yet (`isLazyDelta`) is judged on its stored effects.
  const effectsOn = token => (token.isLazyDelta ? [token._source?.delta?.effects, token.baseActor?.effects].flatMap(collectionContents)
    : collectionContents(token.actor?.effects));
  return [...givers, ...collectionContents(game?.actors).filter(creature => collectionContents(creature.effects).some(gives)),
    ...collectionContents(game?.scenes).flatMap(scene => collectionContents(scene.tokens)).filter(token => !token.actorLink && effectsOn(token).some(gives))
      .map(token => token.actor)].filter(creature => creature && (creature.uuid !== actor.uuid));
}

/** The creature whose aura gives a rule (its source's `bearer`, the Token's uuid; its own creature's without one), or null. */
function auraBearer(context, fromUuidSync) {
  const sources = [context?.owner?.source, context?.source, context?.ruleElement?.source].flatMap(source => [source, source?.parent]);
  const source = sources.find(entry => entry?.aura);
  if ( !source ) return null;
  return source.bearer ? (fromUuidSync?.(source.bearer)?.actor ?? null) : context.actor ?? null;
}

const SEVERAL = Object.freeze({rider: (actor, {game}) => ridersOf(actor, game), summon: (actor, {game}) => summonsOf(actor, game),
  companion: (actor, {game}) => companionsOf(actor, game), bonded: bondedTo,
  controller: (actor, {fromUuidSync}) => (actor.system?.companion?.controllers ?? []).map(uuid => fromUuidSync?.(uuid) ?? null)});
/** Whether creatures are being looked for: V14 builds a Token's Actor as it is asked for, whose own rules then find none. */
let looking = false;

/**
 * The related creatures `creature` (one of RELATED_CREATURES) of a rule's context: one at most, but for the `SEVERAL`.
 * `context.related` wins, as for relatedCreature.
 */
export function relatedCreatures(creature, context={}, options={}) {
  if ( !(creature in SEVERAL) || (context?.related?.[creature] !== undefined) ) return [relatedCreature(creature, context, options)].filter(Boolean);
  if ( !context?.actor || looking ) return [];
  looking = true;
  try {
    return [...new Set(SEVERAL[creature](context.actor, {fromUuidSync: options.fromUuidSync ?? globalThis.fromUuidSync, game: options.game ?? globalThis.game}))].filter(Boolean);
  } finally {
    looking = false;
  }
}

/**
 * The related creature `creature` (one of RELATED_CREATURES) of a rule's predicate or expression context, or null. A
 * caller that knows it better passes `context.related.<creature>`: an Actor, null, or a function giving one when first
 * read. Otherwise the giver is read from the effect carrying the rule (carryingEffect) and the summoner from its creature
 * (`context.actor`).
 */
export function relatedCreature(creature, context={}, {fromUuidSync=globalThis.fromUuidSync, game=globalThis.game}={}) {
  const given = context?.related?.[creature];
  if ( given !== undefined ) return ((typeof given === "function") ? given() : given) ?? null;
  if ( creature === "giver" ) {
    const effect = carryingEffect(context, fromUuidSync);
    return effect ? effectGiverActor(effect, fromUuidSync, game) : null;
  }
  if ( creature === "summoner" ) return summonerOf(context?.actor, {fromUuidSync, game});
  if ( creature === "mount" ) return context?.actor ? mountedOn(context.actor, game) : null;
  if ( creature === "bearer" ) return auraBearer(context, fromUuidSync);
  return (creature in SEVERAL) ? (relatedCreatures(creature, context, {fromUuidSync, game})[0] ?? null) : null;
}

/**
 * What a rule sees of a related creature: it as `actor`, its system, its statuses as `conditions`, and `distance`, the
 * feet from the rule's creature to it, where the rule's caller measures Tokens (`context.distanceTo(actor)`: an automatic
 * Trigger's, the nearest of its Tokens on the Scene). Absent with no measure or no Token there, so "more than 30 feet
 * away" (`{not: {atMost}}`) holds then.
 */
export function relatedContext(actor, context={}) {
  const seen = {actor, actorSystem: actor?.system ?? null, conditions: [...(actor?.statuses ?? [])]};
  const measure = context?.distanceTo;
  if ( typeof measure === "function" ) Object.defineProperty(seen, "distance", {enumerable: true, get: () => measure(actor) ?? undefined});
  return seen;
}
