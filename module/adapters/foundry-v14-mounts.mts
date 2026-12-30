import {completedTargetRefs} from "../helpers/target-actor-refs.mjs";
import {rolledTargets} from "../helpers/forced-movement.mjs";
import {CREATURE_SIZE_ORDER} from "../helpers/grid-footprints.mjs";
import {effectsFrom} from "../helpers/effect-sources.mjs";
import {gmNotice} from "../helpers/gm-notice.mjs";
import {MOUNT_AHEAD} from "../helpers/combat.mjs";
import {runAuthorityAction} from "./foundry-v14-automation-dispatcher.mjs";
import {combatantOf, combatOf, creatureToken, creatureTokens, deadCreature, goesWithDeath, mountOf, ridersOf} from "./foundry-v14-creature-tokens.mjs";
import {tokensHostile} from "./foundry-v14-hostility.mjs";
import {centreOf, foundryTokenCreatureSize, standingAt} from "./foundry-v14-tactical-grid-adapter.mjs";
import {blink, spaceBeside, type TeleportToken} from "./foundry-v14-teleport.mjs";
import {sceneCollision} from "./foundry-v14-walls.mjs";

/**
 * Mounted Combat (2024), all of it on the active GM's client. Who rides whom is the rider's Token flag
 * (`flags.wildpath.mount`, its mount's Token id: mountOf); the mount carries a `ridden` effect its rider gave it, which a
 * controlled mount's control, turn and Actions hang on (common-actions.mts). An Action's `mount: "on"` puts its creature up on
 * its target, `mount: "off"` takes it off (with a save, those who failed it: falling off).
 * - The rider goes wherever its mount's Token goes, displaced: no Speed spent, no portal or stairs of its own (its mount's
 *   take it along), no Opportunity Attack against it, which the mount's own move provokes as any (2024 has no rule of its own for it). For distances and an Action's area it fills its mount's
 *   space (foundryTokenToSpace), for a lasting area its own Token's; it holds none itself (liesOnCreature), and moves by itself only by getting off.
 * - "You must succeed on a DC 10 Dexterity saving throw or fall off, landing with the Prone condition" beside it: when the
 *   mount is moved against its will, or either of them is knocked Prone.
 *   shortcut: asked once the mount has moved, not before; both ends are within 5 feet of it, so only the landing differs.
 * - A controlled mount's "Initiative changes to match yours": just before its rider's, so its refill comes first and what
 *   lasts until its next turn (Dodge) lasts a round. One not in its rider's fight joins it.
 * - The ride ends with the effect, however that ends, with either Token, with either creature's death, and when the rider is
 *   moved off its mount (a push, its own teleport). It does not end with the combat.
 * - The GM's Ctrl+Z reaches the GM's own changes, never what a ride writes on its rider's Token (`OF_RIDE`): undone alone,
 *   that would put the rider off its mount. Undoing the mount's move takes the rider back with it.
 * - A mount taken to another Scene (a portal, cut and paste) has its riders brought after it, and the ride goes on; a rider
 *   taken alone leaves its mount. shortcut: Foundry takes the players who view a portal's mover along, not a passenger's.
 */

type Data = Record<string, unknown>;
interface RideEffect {id?: string; parent?: MountActor | null; statuses?: Iterable<string>; delete?(): Promise<unknown>;
  update?(data: Data): Promise<unknown>;
  flags?: {wildpath?: {controlRef?: string; conditionEffect?: {sourceRef?: string | null; originRef?: string | null; metadata?: {ridden?: boolean; control?: boolean}}}}}
type RiderFlags = {wildpath?: {mount?: string | null}} | undefined;
interface MountActor {uuid: string; type?: string; statuses?: Iterable<string>; effects?: Iterable<RideEffect>;
  isToken?: boolean; system?: {companion?: {controllers?: string[]}}; update?(data: Data): Promise<unknown>; getGrantedMovement?(): Array<{mode?: string}>; refillTurn?(): Promise<unknown>}
type MountToken = Omit<TeleportToken, "actor"> & {actor?: MountActor | null; name?: string; sort?: number; hidden?: boolean; actorId?: string | null; actorLink?: boolean;
  level?: string | null; disposition?: number; clone?(data: Data, context: Data): MountToken; toObject?(): Data & {flags: {wildpath: Data}}};
interface MountCombatant {id: string; flags?: {wildpath?: {before?: string}}; initiative?: number | null; token?: MountToken | null; tokenId?: string | null; sceneId?: string | null;
  update(data: Data): Promise<unknown>}
interface MountCombat {started?: boolean; combatants?: Iterable<MountCombatant> | null; createEmbeddedDocuments(type: string, data: Data[]): Promise<unknown>}

/** Marks a ride's own update of its rider's Token (`options.wildpath`): the GM's undo list doesn't keep it. */
const OF_RIDE = {ofRide: true};

const sizeOf = (token: MountToken) => (CREATURE_SIZE_ORDER as readonly string[]).indexOf(foundryTokenCreatureSize(token as never) as string);
const flies = (actor: MountActor | null | undefined) => (actor?.getGrantedMovement?.() ?? []).some(movement => movement.mode === "fly");

/** Whether `rider`'s creature may ride `mount`'s: another living creature, not hostile, riding nothing itself (so no ring of riders), a size larger or more. */
export function mayMount(rider: MountToken | null | undefined, mount: MountToken | null | undefined): boolean {
  return Boolean(rider && mount?.actor && (rider !== mount) && !mountOf(rider) && !mountOf(mount) && (mount.actor.type !== "vehicle") && !deadCreature(mount.actor)
    && (sizeOf(mount) > sizeOf(rider)) && !tokensHostile(rider as never, mount as never));
}

/**
 * Takes the update of `token` that is landing off this client's undo list. Foundry adds it just before the update's hook, in
 * the same step, so it is the newest entry; with the Scene not in view none is added (and a duplicated Scene's Token has the
 * id of the one in view).
 */
function forgetUndo(token: MountToken) {
  const {scene, tokens} = (globalThis as {canvas?: {scene?: unknown; tokens?: {history?: {type: string; data: {_id: string}[]}[]}}}).canvas ?? {};
  if ( scene && (scene !== token.parent) ) return;
  const history = tokens?.history;
  const last = history?.at(-1);
  if ( (last?.type === "update") && (last.data.length === 1) && (last.data[0]!._id === token.id) ) history!.pop();
}

/** Where `rider` stands on `mount`: the field at its centre, or without a grid its very centre. */
function seat(rider: MountToken, mount: MountToken) {
  const {grid} = mount.parent!;
  const centre = centreOf(mount as never);
  const half = rider.getCenterPoint({x: 0, y: 0});
  const {x, y} = grid.isGridless ? {x: Math.round(centre.x - half.x), y: Math.round(centre.y - half.y)} : grid.getTopLeftPoint(grid.getOffset(centre));
  return {x, y, elevation: standingAt(mount as never).elevation, ...((mount.level != null) ? {level: mount.level} : {})};
}

/** Whether `rider`'s Token still stands on `mount`'s. */
function seated(rider: MountToken, mount: MountToken) {
  const [at, half, centre] = [standingAt(mount as never), mount.getCenterPoint({x: 0, y: 0}), centreOf(rider as never)];
  return (centre.x >= at.x) && (centre.x <= at.x + (2 * half.x)) && (centre.y >= at.y) && (centre.y <= at.y + (2 * half.y));
}

export function createFoundryMounts({game, coordinator, resolveAction, falling, logger=console, fromUuid=() => null, settled=async () => {},
  onDismounted=async () => {}}: {
  game: {users?: {activeGM?: {id?: string} | null}; user?: {id?: string}; i18n?: {localize?(key: string): string}; combats?: unknown};
  coordinator: unknown; resolveAction: unknown; logger?: Pick<Console, "warn">; fromUuid?: (uuid: string) => Promise<unknown> | unknown;
  falling: {fall(actor: never, token: never): Promise<unknown>; landed(): Promise<unknown>}; settled?: () => Promise<unknown>;
  onDismounted?: (actor: MountActor) => Promise<unknown>}) {
  const isActiveGM = () => Boolean(game.user?.id) && (game.users?.activeGM?.id === game.user?.id);
  let sequence = 0;
  // The riders this client is moving now, and those whose save is to come or being made: one save for one shove, however many
  // steps, and the Prone of a fall off or of a flying mount's landing asks no second one.
  const moving = new Set<string>();
  const shaken = new Set<string>();
  // One rider's move at a time, each to where its mount stands by then.
  let queue: Promise<unknown> = Promise.resolve();
  // One at a time too: two Tokens of one creature would each end the same ride.
  let tidying: Promise<unknown> = Promise.resolve();

  const ridden = (effect: RideEffect) => effect.flags?.wildpath?.conditionEffect?.metadata?.ridden === true;
  const rides = (mount: MountToken, rider: MountToken) => (effectsFrom(mount.actor as never, rider.actor as never, game as never) as RideEffect[])
    .filter(ridden);
  const controlledBy = (mount: MountToken, rider: MountToken) => rides(mount, rider)
    .some(effect => effect.flags?.wildpath?.conditionEffect?.metadata?.control);

  async function place(rider: MountToken, at: {x: number; y: number}, action?: "displace") {
    moving.add(rider.id);
    try { await blink(rider, at, "teleport", OF_RIDE, action); } finally { moving.delete(rider.id); }
  }

  /** `rider` to its seat, wherever its mount stands once the moves before are done. */
  function follow(rider: MountToken) {
    const run = queue.then(async () => {
      // A fall writes its riders' height itself.
      await falling.landed();
      const mount = mountOf(rider);
      if ( !mount ) return;
      const at = seat(rider, mount);
      const now = standingAt(rider as never);
      if ( (now.x === at.x) && (now.y === at.y) && (now.elevation === at.elevation) && ((at.level ?? null) === (rider.level ?? null)) ) return;
      await place(rider, at, "displace");
    });
    queue = run.catch(() => undefined);
    return run;
  }

  /** Every rider on `scenes` to its seat: a Player may move a mount while no GM is connected, and nobody took its rider along. */
  async function catchUp(scenes: Iterable<{tokens?: Iterable<unknown>}>) {
    if ( !isActiveGM() ) return;
    const riders = [...scenes].flatMap(scene => [...(scene.tokens ?? [])] as MountToken[]).filter(mountOf);
    await Promise.all(riders.map(follow));
  }

  async function getOn(rider: MountToken, mount: MountToken) {
    const given = rides(mount, rider);
    if ( !given.length ) return; // refused (immune to it)
    // Judged again: what changed since it was offered (a death, another ride) leaves nothing behind.
    if ( !mayMount(rider, mount) ) {
      for ( const effect of given ) await effect.delete?.();
      return;
    }
    await rider.update({"flags.wildpath.mount": mount.id, sort: (Number(mount.sort) || 0) + 1}, {wildpath: OF_RIDE});
    await follow(rider);
    if ( !controlledBy(mount, rider) ) return;
    const moved = await keepOrder(mount, rider);
    // "A controlled mount can move and act even on the turn that you mount it." Not again for getting off and on: its place
    // is before its rider's already then, and it has had this turn's resources.
    if ( moved && (combatOf(rider, game as never) as MountCombat | null)?.started ) await mount.actor?.refillTurn?.();
  }

  /**
   * `token`'s creature's Tokens that tell whether it rides or is ridden: on the active Scene only those there, as play has moved
   * on from a ride left behind on another. One whose Scene is gone tells nothing of where play is.
   */
  function countedTokens(token: MountToken) {
    const tokens = creatureTokens(token.actor as never) as unknown as MountToken[];
    return ((token.parent as {active?: boolean} | null)?.active && tokens.includes(token)) ? tokens.filter(each => each.parent === token.parent) : tokens;
  }

  /** What lasts only while `rider`'s creature rides (`endsWhen: "dismounts"`) ends, unless it still does. */
  async function endOffMount(rider: MountToken) {
    if ( rider.actor && !countedTokens(rider).some(mountOf) ) await onDismounted(rider.actor);
  }

  /** `rider` names no mount any more; where it stands is left alone. */
  async function forgetMount(rider: MountToken) {
    await rider.update({"flags.wildpath.mount": null}, {wildpath: OF_RIDE});
    await endOffMount(rider);
  }

  function tidy(run: () => Promise<unknown>) {
    const done = tidying.then(run);
    tidying = done.catch(() => undefined);
    return done;
  }

  /**
   * Ends the rides of `token`'s creature when none of its Tokens that count carries a rider. Riders left behind on another
   * Scene forget it first, so that nobody there gets off (and falls).
   */
  async function endEmptyRide(token: MountToken) {
    const given = [...(token.actor?.effects ?? [])].filter(ridden);
    if ( !given.length ) return;
    if ( countedTokens(token).some(each => ridersOf(each).length) ) return;
    const tokens = creatureTokens(token.actor as never) as unknown as MountToken[];
    for ( const rider of tokens.flatMap(each => ridersOf(each)) ) await forgetMount(rider);
    for ( const effect of given ) await effect.delete?.();
  }

  /**
   * `rider` off `mount`: beside it, nearest where it sits and no wall between, or where it stands when it is off already or
   * nothing is free. Off a flying mount, one that `fell` or can't fly itself drops from there.
   */
  async function getOff(rider: MountToken, mount: MountToken, {fell=false} = {}) {
    await forgetMount(rider);
    // A mount whose Token is gone was seen to by onTokenDeleted: an unlinked one's effects went with it and can't be deleted.
    const stands = Boolean(rider.parent?.tokens.get?.(mount.id));
    // So do those of one that leaves as it dies (a summon), whose Token may go before the server is asked to delete one.
    if ( stands && !goesWithDeath(mount, mount.actor) ) for ( const effect of rides(mount, rider) ) await effect.delete?.();
    // Falling with its mount, it is set beside it on the ground.
    await falling.landed();
    await queue;
    if ( stands && seated(rider, mount) ) {
      const collides = sceneCollision(rider.parent as never, {token: rider as never});
      const from = centreOf(mount as never);
      const beside = spaceBeside(rider as never, mount as never, position => !collides(from, rider.getCenterPoint(position), {type: "move"}));
      if ( beside ) await place(rider, beside);
      else gmNotice("WILDPATH.NOTICE.DismountNoRoom", {name: rider.name ?? ""}, undefined, {logger});
    }
    if ( rider.actor && flies(mount.actor) && (fell || !flies(rider.actor)) ) await falling.fall(rider.actor as never, rider as never);
  }

  /** The save to stay on, once whatever moved the mount is done. */
  async function shake(rider: MountToken) {
    if ( shaken.has(rider.id) ) return;
    shaken.add(rider.id);
    try {
      await settled();
      await queue;
      await stayOn(rider);
    } finally {
      shaken.delete(rider.id);
    }
  }

  async function stayOn(rider: MountToken) {
    if ( !mountOf(rider) || !rider.actor ) return;
    const label = game.i18n?.localize?.("WILDPATH.COMMON.FallingOff") ?? "Falling Off";
    const self = {actorRef: rider.actor.uuid, tokenId: rider.id, sceneId: rider.parent!.id};
    await runAuthorityAction({coordinator: coordinator as never, resolveAction: resolveAction as never, logger, senderUserId: String(game.user?.id),
      resolutionId: `falling-off:${rider.actor.uuid}:${++sequence}`, label, actorRef: rider.actor.uuid,
      source: {tokenId: rider.id, sceneId: rider.parent!.id}, target: self,
      definition: {schemaVersion: 1, id: "action:falling-off", label, costs: {allOf: []}, metadata: {sourceless: true}, mount: "off",
        save: {ability: "agility", dc: {value: 10}},
        effects: [{id: "fell-off", type: "condition", conditionId: "prone", saveOutcomePolicy: "failure"}]}});
  }

  /**
   * A controlled mount's place in the turn order: just before its rider's, in the rider's fight, others tied with that rider
   * still ahead of both (`flags.wildpath.before`: WildPathCombat#_sortCombatants). Whether that changed it.
   */
  async function keepOrder(mount: MountToken, rider: MountToken) {
    const combat = combatOf(rider, game as never) as MountCombat | null;
    const own = combatantOf(rider, combat) as MountCombatant | null;
    if ( !combat || !own ) return false;
    const initiative = (typeof own.initiative === "number") ? own.initiative + MOUNT_AHEAD : null;
    const flags = {wildpath: {before: own.id}};
    const placed = combatantOf(mount, combat) as MountCombatant | null;
    if ( !placed ) await combat.createEmbeddedDocuments("Combatant", [{tokenId: mount.id, sceneId: mount.parent?.id, actorId: mount.actorId ?? null,
      hidden: mount.hidden ?? false, initiative, flags}]);
    else if ( (initiative !== null) && ((placed.initiative !== initiative) || (placed.flags?.wildpath?.before !== own.id)) ) await placed.update({initiative, flags});
    else return false;
    return true;
  }

  /** An Action with `mount` completed. */
  async function afterResolution({state}: {state?: Data}) {
    const definition = state?.actionDefinition as {mount?: string; save?: unknown} | undefined;
    if ( !state || !definition?.mount || !isActiveGM() ) return;
    const source = await fromUuid(String((state.source as Data | undefined)?.tokenRef ?? "")) as MountToken | null;
    const tokenOf = (target: {tokenId?: string | null} | null | undefined) => source?.parent?.tokens.get?.(String(target?.tokenId ?? "")) as MountToken | undefined;
    if ( !source ) return;
    if ( definition.mount === "on" ) {
      const mount = tokenOf((completedTargetRefs(state) as {tokenId?: string}[])[0]);
      if ( mount ) await getOn(source, mount);
      return;
    }
    for ( const rider of definition.save ? rolledTargets(state, definition).map(target => tokenOf(target as never)) : [source] ) {
      const mount = mountOf(rider);
      if ( rider && mount ) await getOff(rider, mount, {fell: Boolean(definition.save)});
    }
  }

  /** A Token moved: its riders go along, and a rider moved off its mount no longer rides it. */
  async function onTokenUpdated(token: MountToken, changed: Data = {}, options: {wildpath?: {movementKind?: string; ofRide?: boolean}} = {}) {
    if ( !isActiveGM() ) return;
    if ( options.wildpath?.ofRide ) forgetUndo(token);
    if ( !["x", "y", "elevation", "level"].some(key => key in changed) ) return;
    const mount = mountOf(token);
    if ( mount && !moving.has(token.id) && !seated(token, mount) ) await getOff(token, mount);
    // A fall straight down shakes nobody off: what it does to them follows it (falling.mts).
    const shoved = (options.wildpath?.movementKind === "forced") && (("x" in changed) || ("y" in changed));
    await Promise.all(ridersOf(token).map(async rider => {
      const followed = follow(rider);
      if ( shoved ) await shake(rider);
      await followed;
    }));
  }

  /**
   * `riders`, left behind as their mount went to another Scene (`mount`, its Token there), after it and onto it, as V14 takes a
   * Token there (Region#teleportTokens): made anew and the old one deleted in one batch. Those that arrived.
   */
  async function bring(riders: MountToken[], mount: MountToken) {
    const scene = mount.parent as NonNullable<MountToken["parent"]> & {uuid: string};
    const {documents, utils} = (globalThis as unknown as {foundry: {documents: {modifyBatch(operations: Data[]): Promise<unknown>};
      utils: {randomID(): string}}}).foundry;
    const data = riders.map(rider => {
      const made = rider.clone!({}, {parent: scene});
      const source = made.toObject!();
      return {...source, ...seat(made, mount), _id: scene.tokens.get?.(rider.id) ? utils.randomID() : rider.id, sort: (Number(mount.sort) || 0) + 1,
        flags: {...source.flags, wildpath: {...source.flags.wildpath, mount: mount.id}}};
    });
    try {
      // `isUndo`: kept off the GM's undo list, whose Ctrl+Z would delete the rider here, or set a second where the mount left.
      await documents.modifyBatch([{action: "create", documentName: "Token", parent: scene, data, keepId: true, isUndo: true, wildpath: OF_RIDE},
        {action: "delete", documentName: "Token", parent: riders[0]!.parent, ids: riders.map(rider => rider.id), isUndo: true,
          replacements: Object.fromEntries(riders.map((rider, index) => [rider.id, `${scene.uuid}.Token.${data[index]!._id}`]))}]);
    } catch ( error ) {
      logger.warn("Wild Path | A mount's riders could not follow it to its new Scene", error);
      return [];
    }
    // V14 only notifies of an operation of the batch the server refused.
    return riders.filter((_rider, index) => scene.tokens.get?.(data[index]!._id));
  }

  /** An unlinked rider is another Actor on its new Scene (`from`, now `to`): its ride on `mount`, and its control, name that one. */
  async function renameRider(mount: MountToken, from: MountToken, to: MountToken) {
    const [was, is] = [from.actor!.uuid, to.actor!.uuid];
    const renamed = (ref: string | null | undefined) => (ref === `token:${from.id}`) ? `token:${to.id}` : (ref?.replace(was, is) ?? null);
    for ( const effect of [...(mount.actor?.effects ?? [])].filter(ridden) ) {
      const {controlRef, conditionEffect: {sourceRef, originRef}={}} = effect.flags?.wildpath ?? {};
      if ( (sourceRef !== `token:${from.id}`) && !originRef?.endsWith(was) ) continue;
      await effect.update?.({"flags.wildpath.conditionEffect.sourceRef": renamed(sourceRef), "flags.wildpath.conditionEffect.originRef": renamed(originRef),
        ...((controlRef === was) ? {"flags.wildpath.controlRef": is} : {})});
    }
    const controllers = mount.actor?.system?.companion?.controllers ?? [];
    if ( controllers.includes(was) ) await mount.actor!.update?.({"system.companion.controllers": controllers.map(ref => ((ref === was) ? is : ref))});
  }

  /** Either Token gone, or taken to another Scene (`replacements`: its new uuid): its creature's ride is over, but its riders follow a mount there. */
  async function onTokenDeleted(token: MountToken, {replacements={}}: {replacements?: Record<string, string>} = {}) {
    if ( !isActiveGM() ) return;
    const mount = mountOf(token);
    if ( mount ) for ( const effect of rides(mount, token) ) await effect.delete?.();
    const wasRidden = [...(token.actor?.effects ?? [])].some(ridden);
    const taken = (wasRidden || (token.flags as RiderFlags)?.wildpath?.mount) ? replacements[token.id] : null;
    const arrived = taken ? await fromUuid(taken) as MountToken | null : null;
    // V14 keeps a Token's id on the next Scene: a mount left behind that comes after would find its rider naming it still.
    if ( arrived && (arrived.flags as RiderFlags)?.wildpath?.mount && !mountOf(arrived) ) await forgetMount(arrived);
    const carrier = mountOf(arrived);
    if ( carrier && token.actor?.isToken && arrived?.actor ) await renameRider(carrier, token, arrived);
    const riders = ([...(token.parent?.tokens ?? [])] as MountToken[]).filter(rider => (rider.flags as RiderFlags)?.wildpath?.mount === token.id);
    const along = arrived ? riders.filter(rider => rides(token, rider).length) : [];
    const brought = (arrived && along.length) ? await bring(along, arrived) : [];
    // What it was ridden by stays on a creature that lives on: on its new Token, or a world Actor ridden nowhere else.
    const left = (taken && wasRidden) ? arrived?.actor : (token.actor?.isToken ? null : token.actor);
    if ( left && !(creatureTokens(left as never) as unknown as MountToken[]).some(other => ridersOf(other).length) ) {
      for ( const effect of [...(left.effects ?? [])].filter(ridden) ) await effect.delete?.();
    }
    for ( const rider of riders ) if ( !brought.includes(rider) ) await getOff(rider, token);
    // Its own ride: a world Actor lives on without this Token; an unlinked rider's effects went with it.
    if ( (token.flags as RiderFlags)?.wildpath?.mount && !token.actor?.isToken ) await endOffMount(token);
  }

  /**
   * A Token made here (placed, pasted, or its deletion undone), never one on its way from another Scene (V14 makes it with its
   * id kept, before the old one goes: onTokenDeleted sees to that). A mount it names that its creature doesn't ride, and a
   * ride of its creature with nobody on it, go without a dismount: nothing moves or falls. Its hook runs with every Token
   * made along with it in place.
   * shortcut: a pasted linked rider passes for its original; upgrade when a ride names its rider's Token.
   */
  function onTokenCreated(token: MountToken, {keepId=false, isUndo=false, wildpath}: {keepId?: boolean; isUndo?: boolean; wildpath?: {ofRide?: boolean}} = {}) {
    if ( !isActiveGM() || (keepId && !isUndo) || wildpath?.ofRide ) return Promise.resolve();
    return tidy(async () => {
      const mount = mountOf(token);
      if ( (token.flags as RiderFlags)?.wildpath?.mount && !(mount && rides(mount, token).length) ) await forgetMount(token);
      await endEmptyRide(token);
    });
  }

  /** A Scene became the active one: what its linked creatures still carry of a ride on the last one ends. */
  function onSceneActivated(scene: {tokens?: Iterable<unknown>}) {
    if ( !isActiveGM() ) return Promise.resolve();
    return tidy(async () => {
      for ( const token of [...(scene.tokens ?? [])] as MountToken[] ) {
        if ( !token.actorLink ) continue;
        await endEmptyRide(token);
        await endOffMount(token);
      }
    });
  }

  /** `scene`'s Tokens that name a mount, and those mounts. */
  function ridesOn(scene: {tokens?: Iterable<unknown>}) {
    const riders = ([...(scene.tokens ?? [])] as MountToken[]).filter(token => (token.flags as RiderFlags)?.wildpath?.mount);
    return {riders, mounts: new Set(riders.map(mountOf).filter((mount): mount is MountToken => Boolean(mount)))};
  }

  /**
   * A Scene made with its Tokens (duplicated, imported), for which V14 calls no createToken: the copies keep their ids, so a
   * rider there names the copied mount. As pasted ones do, they forget the ride, which goes on where it was.
   */
  function onSceneCreated(scene: {tokens?: Iterable<unknown>}) {
    if ( !isActiveGM() ) return Promise.resolve();
    return tidy(async () => {
      const {riders, mounts} = ridesOn(scene);
      for ( const rider of riders ) await forgetMount(rider);
      for ( const mount of mounts ) await endEmptyRide(mount);
    });
  }

  /** A Scene deleted with its Tokens, for which V14 calls no deleteToken: a linked mount ridden nowhere else is free, a linked rider off it. */
  function onSceneDeleted(scene: {tokens?: Iterable<unknown>}) {
    if ( !isActiveGM() ) return Promise.resolve();
    return tidy(async () => {
      const {riders, mounts} = ridesOn(scene);
      for ( const mount of mounts ) if ( mount.actorLink ) await endEmptyRide(mount);
      for ( const rider of riders ) if ( rider.actorLink ) await endOffMount(rider);
    });
  }

  /** Prone on either shakes the rider, and death ends the ride. */
  async function onEffectCreated(effect: RideEffect) {
    const statuses = [...(effect.statuses ?? [])];
    if ( !isActiveGM() || !effect.parent || !statuses.some(status => ["prone", "dead"].includes(status)) ) return;
    const dead = statuses.includes("dead");
    // Already Prone (another source's instance): nothing knocks it down again.
    if ( !dead && [...(effect.parent.effects ?? [])].some(other => (other !== effect) && [...(other.statuses ?? [])].includes("prone")) ) return;
    // Prone where it is now: a Token left on an earlier Scene asks no save.
    const tokens = (dead ? creatureTokens(effect.parent as never) : [creatureToken(effect.parent as never, game as never)].filter(Boolean)) as unknown as MountToken[];
    const riders = tokens.flatMap(token => [...(mountOf(token) ? [token] : []), ...ridersOf(token)]);
    for ( const rider of riders ) {
      const mount = mountOf(rider);
      if ( !mount ) continue;
      if ( dead ) await getOff(rider, mount, {fell: true});
      else await shake(rider);
    }
  }

  /** The `ridden` effect ended, by whatever ended it: its rider gets off. */
  async function onEffectDeleted(effect: RideEffect) {
    if ( !isActiveGM() || !effect.parent || !effect.flags?.wildpath?.conditionEffect?.metadata?.ridden ) return;
    for ( const mount of creatureTokens(effect.parent as never) as unknown as MountToken[] ) {
      for ( const rider of ridersOf(mount) ) if ( !rides(mount, rider).length ) await getOff(rider, mount);
    }
  }

  /** The rider a mount follows in the turn order: the one controlling it, or null. */
  const riderControlling = (mount: MountToken) => ridersOf(mount).find(each => controlledBy(mount, each)) ?? null;

  /** A place in the turn order set or changed: a controlled mount's follows its rider's (one rider's: two would move it without end). */
  async function onInitiative(combatant: MountCombatant) {
    const token = combatant.token;
    if ( !isActiveGM() || !token ) return;
    for ( const mount of [mountOf(token), token] ) {
      const rider = mount && riderControlling(mount);
      if ( rider ) await keepOrder(mount, rider);
    }
  }

  return {afterResolution, catchUp, onTokenUpdated, onTokenCreated, onTokenDeleted, onSceneActivated, onSceneCreated, onSceneDeleted, onEffectCreated, onEffectDeleted, onInitiative, riderControlling};
}
