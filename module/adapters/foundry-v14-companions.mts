/**
 * Companions, summons and sidekicks (maintainer decision, 2026-10-14). A companion lists the creatures that
 * control it in `system.companion.controllers`. Control is shared: every Player who owns one of those
 * controllers owns the companion too, so a large summoning can be split between Players. Only a GM may change
 * ownership, so a Player's change is asked of the active GM through a user query.
 */
import {effectGiverActor} from "../helpers/effect-sources.mjs";
import {collectionContents} from "../helpers/collections.mjs";
import {takingProblems} from "./foundry-v14-companion-limits.mjs";

type Data = Record<string, unknown>;
/** Each Player's ownership of a companion before they controlled it, by user id; null once it is given back. */
type OwnershipRecord = Record<string, number | null>;
interface User {id: string; isGM?: boolean}
interface CompanionActor {
  uuid: string;
  /** The compendium it is in: no creature of the world. */
  pack?: string | null;
  ownership?: Record<string, number>;
  system?: {companion?: {kind?: string; controllers?: string[]}};
  flags?: {wildpath?: {ownershipBefore?: OwnershipRecord; controlLink?: string | null; gearControls?: string[]}};
  effects?: Iterable<ControlEffect>;
  /** The links of the creatures its worn gear controls (`ControlCreature`). */
  controlLinks?(): string[];
  testUserPermission?(user: unknown, level: string): boolean;
  update(data: Data): Promise<unknown>;
}

export const COMPANION_QUERY = "wildpath.companionControl";
export const COMPANION_KINDS = Object.freeze(["companion", "summon", "sidekick"]);
const OWNER = 3;
const INHERIT = -1;
const MAX_CONTROLLERS = 20;

/**
 * The ownership changes that make every Player who owns one of `controllers` an owner of the companion, and return a
 * Player who no longer owns any to what they had before. GMs are left alone. `record` holds what each Player had, noted as
 * they gain control, and `noted` the changes to it. One who gained it before there was a record returns to the default.
 */
export function companionOwnershipChanges({ownership={}, record={}, previous=[], controllers, users, owns}: {
  ownership?: Record<string, number> | undefined; record?: OwnershipRecord | undefined; previous?: readonly string[];
  controllers: readonly string[]; users: Iterable<User>; owns(userId: string, controllerRef: string): boolean;
}) {
  const changes: Record<string, number> = {};
  const noted: OwnershipRecord = {};
  for ( const user of users ) {
    if ( user.isGM ) continue;
    const now = controllers.some(ref => owns(user.id, ref));
    const level = ownership[user.id] ?? INHERIT;
    const had = record[user.id] ?? null;
    const before = (had !== null) || previous.some(ref => owns(user.id, ref));
    if ( now ) {
      if ( (had === null) && (!before || (level !== OWNER)) ) noted[user.id] = level;
      if ( level !== OWNER ) changes[user.id] = OWNER;
    } else if ( before ) {
      if ( had !== null ) noted[user.id] = null;
      // An ownership the GM changed meanwhile stays.
      if ( (level === OWNER) && (had !== OWNER) ) changes[user.id] = had ?? INHERIT;
    }
  }
  return {changes, noted};
}

declare const foundry: {data: {operators: {ForcedReplacement: {create(value: unknown): unknown}}}};

export function createFoundryCompanions({game, fromUuid, replace=value => foundry.data.operators.ForcedReplacement.create(value)}: {
  game: {actors?: object; scenes?: object; user: User; users?: Iterable<User> & {activeGM?: (User & {query?(name: string, data: Data,
    options: {timeout: number}): Promise<unknown>}) | null}};
  fromUuid: (uuid: string) => Promise<unknown> | unknown;
  replace?: (value: unknown) => unknown;
}) {
  const resolve = async (ref: string) => await fromUuid(ref) as CompanionActor | null;

  async function apply(companion: CompanionActor, {controllers, kind}: {controllers: readonly string[]; kind?: string | undefined}) {
    const refs = [...new Set(controllers.filter(ref => typeof ref === "string" && ref))].slice(0, MAX_CONTROLLERS);
    const current = companion.system?.companion ?? {};
    const previous = current.controllers ?? [];
    const documents = new Map<string, CompanionActor | null>();
    for ( const ref of new Set([...refs, ...previous]) ) documents.set(ref, await resolve(ref));
    const kept = refs.filter(ref => documents.get(ref));
    const users = [...(game.users ?? [])];
    const {changes, noted} = companionOwnershipChanges({ownership: companion.ownership, record: companion.flags?.wildpath?.ownershipBefore, previous, controllers: kept, users,
      owns: (userId, ref) => documents.get(ref)?.testUserPermission?.(users.find(user => user.id === userId), "OWNER") === true});
    // Whole, without who is back to the default: V14 deletes no single key of it, and on an Actor a stored -1 is no access
    // or, on an unlinked Token's, a question Token and Actor pass to each other without end.
    const ownership = Object.fromEntries(Object.entries({...companion.ownership, ...changes}).filter(([, level]) => level !== INHERIT));
    await companion.update({
      "system.companion": {kind: COMPANION_KINDS.includes(String(kind)) ? kind : (current.kind ?? "companion"), controllers: kept},
      ...(Object.keys(changes).length ? {ownership: replace(ownership)} : {}),
      ...Object.fromEntries(Object.entries(noted).map(([id, level]) => [`flags.wildpath.ownershipBefore.${id}`, level]))
    });
    return {ok: true, controllers: kept};
  }

  /** Set who controls a companion. A GM applies it; a Player who owns the companion asks the active GM. */
  async function setControllers(companion: CompanionActor, options: {controllers: readonly string[]; kind?: string | undefined}) {
    if ( game.user.isGM ) return apply(companion, options);
    const gm = game.users?.activeGM;
    if ( !gm?.query ) return {ok: false, reason: "No GM is connected to change who controls this creature."};
    return gm.query(COMPANION_QUERY, {actorUuid: companion.uuid, controllers: [...options.controllers], kind: options.kind ?? null},
      {timeout: 15000});
  }

  /** The GM's handler: the server-attested sender must own the companion. */
  async function handleQuery(payload: Data = {}, {user=null}: {user?: unknown} = {}) {
    if ( !game.user.isGM || !user || (typeof payload.actorUuid !== "string") || !Array.isArray(payload.controllers) ) return {ok: false};
    const companion = await resolve(payload.actorUuid);
    if ( !companion?.testUserPermission?.(user, "OWNER") ) return {ok: false};
    const controllers = payload.controllers.filter((ref): ref is string => typeof ref === "string");
    const kind = COMPANION_KINDS.includes(String(payload.kind)) ? String(payload.kind) : (companion.system?.companion?.kind ?? "companion");
    // A master's limit (CompanionLimit) holds for whom a player's change newly makes one, a summon that is to be a companion
    // too. Only a GM goes over it.
    const had = (companion.system?.companion?.kind === "summon") ? [] : (companion.system?.companion?.controllers ?? []);
    if ( kind !== "summon" ) for ( const ref of new Set(controllers) ) {
      const master = had.includes(ref) ? null : await resolve(ref);
      const problems = master ? takingProblems(master, companion) : [];
      if ( problems.length ) return {ok: false, reason: problems.join(" ")};
    }
    return apply(companion, {controllers, kind});
  }

  const isActiveGM = () => Boolean(game.user.isGM) && (game.users?.activeGM?.id === game.user.id);
  const controlsBy = (effect: ControlEffect) => effect.flags?.wildpath?.conditionEffect?.metadata?.control === true;
  const giverOf = (effect: ControlEffect) => (effectGiverActor as (effect: unknown) => CompanionActor | null)(effect);

  /**
   * An effect giving control (`metadata.control`: Pipes of the Sewers' Swayed, a homebrew domination) makes its creature
   * its giver's companion while it lasts: the active GM adds the giver to its controllers as the effect lands, and takes
   * it off when the last such effect holding it goes, however it ends (its duration, a Trigger's `ends`, the GM). Each such
   * effect notes the controller it holds (`flags.wildpath.controlRef`), so its end takes off only control such effects gave,
   * never a controller the creature had before (a summon's caster), even when its giver can no longer be found (a slain
   * piper's deleted Token).
   * shortcut: disabling such an effect by hand leaves the control; upgrade by answering updateActiveEffect too.
   */
  async function onEffectCreated(effect: ControlEffect) {
    const companion = effect.parent;
    if ( !controlsBy(effect) || effect.disabled || !companion?.system?.companion || !isActiveGM() ) return null;
    const giver = giverOf(effect);
    const controllers = companion.system.companion.controllers ?? [];
    if ( !giver?.uuid || (giver.uuid === companion.uuid) ) return null;
    const held = controllers.includes(giver.uuid);
    // Already its controller by other means: this effect gives nothing, so its end takes nothing.
    if ( held && !heldBy(companion, giver.uuid, effect) ) return null;
    await effect.update?.({"flags.wildpath.controlRef": giver.uuid});
    return held ? null : apply(companion, {controllers: [...controllers, giver.uuid]});
  }

  async function onEffectDeleted(effect: ControlEffect) {
    const companion = effect.parent;
    const ref = effect.flags?.wildpath?.controlRef;
    if ( !ref || !companion?.system?.companion || !isActiveGM() ) return null;
    const controllers = companion.system.companion.controllers ?? [];
    // Another effect still holding it for the same controller keeps the control.
    if ( !controllers.includes(ref) || heldBy(companion, ref, effect) ) return null;
    await apply(companion, {controllers: controllers.filter(each => each !== ref)});
    // Gear its giver still wears for it takes the control over.
    return onGearChanged(await resolve(ref));
  }

  /** The creatures with one of `links` (`flags.wildpath.controlLink`): the world's Actors, and unlinked Tokens' own. */
  const linkedTo = (links: ReadonlySet<string>): CompanionActor[] => {
    const has = (creature: CompanionActor | null | undefined) => links.has(creature?.flags?.wildpath?.controlLink ?? "");
    // One V14 has not built yet (`isLazyDelta`) is judged on its stored data: asked for, it would be built.
    const linked = (token: LinkToken) => (token.isLazyDelta ? links.has(token._source?.delta?.flags?.wildpath?.controlLink ?? token.baseActor?.flags?.wildpath?.controlLink ?? "")
      : has(token.actor));
    return [...(collectionContents(game.actors) as CompanionActor[]).filter(has), ...(collectionContents(game.scenes) as Array<{tokens?: object}>)
      .flatMap(scene => collectionContents(scene.tokens) as LinkToken[]).filter(token => !token.actorLink && linked(token)).flatMap(token => token.actor ?? [])];
  };

  /**
   * Gear that controls a creature (`ControlCreature`): `wearer` is the master of every creature with its link while the rule
   * applies. The creatures it was given are noted on it (`flags.wildpath.gearControls`), so putting the gear away takes only
   * that control: none it had before, and none an effect of its own holds. One the GM took off meanwhile stays off until the
   * gear is put on again.
   */
  async function syncGear(wearer: CompanionActor) {
    const links = new Set(wearer.controlLinks?.() ?? []);
    const noted = wearer.flags?.wildpath?.gearControls ?? [];
    if ( !links.size && !noted.length ) return;
    const linked = links.size ? linkedTo(links).filter(creature => creature.uuid !== wearer.uuid) : [];
    const controls = (creature: CompanionActor) => creature.system?.companion?.controllers?.includes(wearer.uuid) ?? false;
    const kept = noted.filter(uuid => linked.some(creature => creature.uuid === uuid));
    for ( const uuid of noted.filter(each => !kept.includes(each)) ) {
      const creature = await resolve(uuid);
      if ( !creature || !controls(creature) ) continue;
      const effect = [...(creature.effects ?? [])].find(each => controlsBy(each) && !each.disabled && (giverOf(each)?.uuid === wearer.uuid));
      if ( effect ) await effect.update?.({"flags.wildpath.controlRef": wearer.uuid});
      else await apply(creature, {controllers: (creature.system?.companion?.controllers ?? []).filter(ref => ref !== wearer.uuid)});
    }
    for ( const creature of linked ) {
      // A Token takes on what its world Actor was just given, so it is asked now.
      if ( kept.includes(creature.uuid) || controls(creature) || !creature.system?.companion ) continue;
      kept.push(creature.uuid);
      await apply(creature, {controllers: [...(creature.system.companion.controllers ?? []), wearer.uuid]});
    }
    if ( (kept.length !== noted.length) || kept.some(uuid => !noted.includes(uuid)) ) await wearer.update({"flags.wildpath.gearControls": kept});
  }

  /** One change after another: two at once would each give what the other has just given. */
  let queue: Promise<unknown> = Promise.resolve();
  /** Follow `wearer`'s gear, attunement or effects having changed (active GM). */
  function onGearChanged(wearer: CompanionActor | null | undefined): Promise<unknown> {
    if ( !wearer?.controlLinks || wearer.pack || !isActiveGM() ) return Promise.resolve(null);
    const done = queue.then(() => syncGear(wearer));
    queue = done.catch(() => {});
    return done;
  }

  /**
   * Follow a creature given another link (active GM): whoever's gear names the old or the new one.
   * shortcut: a wearer that is an unlinked Token follows with its next change of gear or effects; upgrade by asking the Scenes too.
   */
  async function onLinkChanged(changed: {flags?: {wildpath?: Data}} | undefined) {
    if ( !("controlLink" in (changed?.flags?.wildpath ?? {})) || !isActiveGM() ) return;
    for ( const actor of collectionContents(game.actors) as CompanionActor[] ) await onGearChanged(actor);
  }

  /** Whether another enabled control effect on `companion` than `effect` holds it for `ref`. */
  const heldBy = (companion: NonNullable<ControlEffect["parent"]>, ref: string, effect: ControlEffect) => [...(companion.effects ?? [])]
    .some(other => (other.id !== effect.id) && !other.disabled && (other.flags?.wildpath?.controlRef === ref));

  return {setControllers, handleQuery, onEffectCreated, onEffectDeleted, onGearChanged, onLinkChanged};
}

interface LinkToken {actorLink?: boolean; isLazyDelta?: boolean; actor?: CompanionActor | null; baseActor?: CompanionActor | null; _source?: {delta?: CompanionActor | null}}
interface ControlEffect {
  id?: string; disabled?: boolean; parent?: (CompanionActor & {effects?: Iterable<ControlEffect>}) | null;
  flags?: {wildpath?: {conditionEffect?: {metadata?: {control?: unknown}}; controlRef?: string}};
  update?(data: Data): Promise<unknown>;
}
