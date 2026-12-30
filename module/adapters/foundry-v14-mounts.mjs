import { completedTargetRefs } from "../helpers/target-actor-refs.mjs";
import { rolledTargets } from "../helpers/forced-movement.mjs";
import { CREATURE_SIZE_ORDER } from "../helpers/grid-footprints.mjs";
import { effectsFrom } from "../helpers/effect-sources.mjs";
import { gmNotice } from "../helpers/gm-notice.mjs";
import { MOUNT_AHEAD } from "../helpers/combat.mjs";
import { runAuthorityAction } from "./foundry-v14-automation-dispatcher.mjs";
import { combatantOf, combatOf, creatureToken, creatureTokens, deadCreature, goesWithDeath, mountOf, ridersOf } from "./foundry-v14-creature-tokens.mjs";
import { tokensHostile } from "./foundry-v14-hostility.mjs";
import { centreOf, foundryTokenCreatureSize, standingAt } from "./foundry-v14-tactical-grid-adapter.mjs";
import { blink, spaceBeside } from "./foundry-v14-teleport.mjs";
import { sceneCollision } from "./foundry-v14-walls.mjs";
/** Marks a ride's own update of its rider's Token (`options.wildpath`): the GM's undo list doesn't keep it. */
const OF_RIDE = { ofRide: true };
const sizeOf = (token) => CREATURE_SIZE_ORDER.indexOf(foundryTokenCreatureSize(token));
const flies = (actor) => (actor?.getGrantedMovement?.() ?? []).some(movement => movement.mode === "fly");
/** Whether `rider`'s creature may ride `mount`'s: another living creature, not hostile, riding nothing itself (so no ring of riders), a size larger or more. */
export function mayMount(rider, mount) {
    return Boolean(rider && mount?.actor && (rider !== mount) && !mountOf(rider) && !mountOf(mount) && (mount.actor.type !== "vehicle") && !deadCreature(mount.actor)
        && (sizeOf(mount) > sizeOf(rider)) && !tokensHostile(rider, mount));
}
/**
 * Takes the update of `token` that is landing off this client's undo list. Foundry adds it just before the update's hook, in
 * the same step, so it is the newest entry; with the Scene not in view none is added (and a duplicated Scene's Token has the
 * id of the one in view).
 */
function forgetUndo(token) {
    const { scene, tokens } = globalThis.canvas ?? {};
    if (scene && (scene !== token.parent))
        return;
    const history = tokens?.history;
    const last = history?.at(-1);
    if ((last?.type === "update") && (last.data.length === 1) && (last.data[0]._id === token.id))
        history.pop();
}
/** Where `rider` stands on `mount`: the field at its centre, or without a grid its very centre. */
function seat(rider, mount) {
    const { grid } = mount.parent;
    const centre = centreOf(mount);
    const half = rider.getCenterPoint({ x: 0, y: 0 });
    const { x, y } = grid.isGridless ? { x: Math.round(centre.x - half.x), y: Math.round(centre.y - half.y) } : grid.getTopLeftPoint(grid.getOffset(centre));
    return { x, y, elevation: standingAt(mount).elevation, ...((mount.level != null) ? { level: mount.level } : {}) };
}
/** Whether `rider`'s Token still stands on `mount`'s. */
function seated(rider, mount) {
    const [at, half, centre] = [standingAt(mount), mount.getCenterPoint({ x: 0, y: 0 }), centreOf(rider)];
    return (centre.x >= at.x) && (centre.x <= at.x + (2 * half.x)) && (centre.y >= at.y) && (centre.y <= at.y + (2 * half.y));
}
export function createFoundryMounts({ game, coordinator, resolveAction, falling, logger = console, fromUuid = () => null, settled = async () => { }, onDismounted = async () => { } }) {
    const isActiveGM = () => Boolean(game.user?.id) && (game.users?.activeGM?.id === game.user?.id);
    let sequence = 0;
    // The riders this client is moving now, and those whose save is to come or being made: one save for one shove, however many
    // steps, and the Prone of a fall off or of a flying mount's landing asks no second one.
    const moving = new Set();
    const shaken = new Set();
    // One rider's move at a time, each to where its mount stands by then.
    let queue = Promise.resolve();
    // One at a time too: two Tokens of one creature would each end the same ride.
    let tidying = Promise.resolve();
    const ridden = (effect) => effect.flags?.wildpath?.conditionEffect?.metadata?.ridden === true;
    const rides = (mount, rider) => effectsFrom(mount.actor, rider.actor, game)
        .filter(ridden);
    const controlledBy = (mount, rider) => rides(mount, rider)
        .some(effect => effect.flags?.wildpath?.conditionEffect?.metadata?.control);
    async function place(rider, at, action) {
        moving.add(rider.id);
        try {
            await blink(rider, at, "teleport", OF_RIDE, action);
        }
        finally {
            moving.delete(rider.id);
        }
    }
    /** `rider` to its seat, wherever its mount stands once the moves before are done. */
    function follow(rider) {
        const run = queue.then(async () => {
            // A fall writes its riders' height itself.
            await falling.landed();
            const mount = mountOf(rider);
            if (!mount)
                return;
            const at = seat(rider, mount);
            const now = standingAt(rider);
            if ((now.x === at.x) && (now.y === at.y) && (now.elevation === at.elevation) && ((at.level ?? null) === (rider.level ?? null)))
                return;
            await place(rider, at, "displace");
        });
        queue = run.catch(() => undefined);
        return run;
    }
    /** Every rider on `scenes` to its seat: a Player may move a mount while no GM is connected, and nobody took its rider along. */
    async function catchUp(scenes) {
        if (!isActiveGM())
            return;
        const riders = [...scenes].flatMap(scene => [...(scene.tokens ?? [])]).filter(mountOf);
        await Promise.all(riders.map(follow));
    }
    async function getOn(rider, mount) {
        const given = rides(mount, rider);
        if (!given.length)
            return; // refused (immune to it)
        // Judged again: what changed since it was offered (a death, another ride) leaves nothing behind.
        if (!mayMount(rider, mount)) {
            for (const effect of given)
                await effect.delete?.();
            return;
        }
        await rider.update({ "flags.wildpath.mount": mount.id, sort: (Number(mount.sort) || 0) + 1 }, { wildpath: OF_RIDE });
        await follow(rider);
        if (!controlledBy(mount, rider))
            return;
        const moved = await keepOrder(mount, rider);
        // "A controlled mount can move and act even on the turn that you mount it." Not again for getting off and on: its place
        // is before its rider's already then, and it has had this turn's resources.
        if (moved && combatOf(rider, game)?.started)
            await mount.actor?.refillTurn?.();
    }
    /**
     * `token`'s creature's Tokens that tell whether it rides or is ridden: on the active Scene only those there, as play has moved
     * on from a ride left behind on another. One whose Scene is gone tells nothing of where play is.
     */
    function countedTokens(token) {
        const tokens = creatureTokens(token.actor);
        return (token.parent?.active && tokens.includes(token)) ? tokens.filter(each => each.parent === token.parent) : tokens;
    }
    /** What lasts only while `rider`'s creature rides (`endsWhen: "dismounts"`) ends, unless it still does. */
    async function endOffMount(rider) {
        if (rider.actor && !countedTokens(rider).some(mountOf))
            await onDismounted(rider.actor);
    }
    /** `rider` names no mount any more; where it stands is left alone. */
    async function forgetMount(rider) {
        await rider.update({ "flags.wildpath.mount": null }, { wildpath: OF_RIDE });
        await endOffMount(rider);
    }
    function tidy(run) {
        const done = tidying.then(run);
        tidying = done.catch(() => undefined);
        return done;
    }
    /**
     * Ends the rides of `token`'s creature when none of its Tokens that count carries a rider. Riders left behind on another
     * Scene forget it first, so that nobody there gets off (and falls).
     */
    async function endEmptyRide(token) {
        const given = [...(token.actor?.effects ?? [])].filter(ridden);
        if (!given.length)
            return;
        if (countedTokens(token).some(each => ridersOf(each).length))
            return;
        const tokens = creatureTokens(token.actor);
        for (const rider of tokens.flatMap(each => ridersOf(each)))
            await forgetMount(rider);
        for (const effect of given)
            await effect.delete?.();
    }
    /**
     * `rider` off `mount`: beside it, nearest where it sits and no wall between, or where it stands when it is off already or
     * nothing is free. Off a flying mount, one that `fell` or can't fly itself drops from there.
     */
    async function getOff(rider, mount, { fell = false } = {}) {
        await forgetMount(rider);
        // A mount whose Token is gone was seen to by onTokenDeleted: an unlinked one's effects went with it and can't be deleted.
        const stands = Boolean(rider.parent?.tokens.get?.(mount.id));
        // So do those of one that leaves as it dies (a summon), whose Token may go before the server is asked to delete one.
        if (stands && !goesWithDeath(mount, mount.actor))
            for (const effect of rides(mount, rider))
                await effect.delete?.();
        // Falling with its mount, it is set beside it on the ground.
        await falling.landed();
        await queue;
        if (stands && seated(rider, mount)) {
            const collides = sceneCollision(rider.parent, { token: rider });
            const from = centreOf(mount);
            const beside = spaceBeside(rider, mount, position => !collides(from, rider.getCenterPoint(position), { type: "move" }));
            if (beside)
                await place(rider, beside);
            else
                gmNotice("WILDPATH.NOTICE.DismountNoRoom", { name: rider.name ?? "" }, undefined, { logger });
        }
        if (rider.actor && flies(mount.actor) && (fell || !flies(rider.actor)))
            await falling.fall(rider.actor, rider);
    }
    /** The save to stay on, once whatever moved the mount is done. */
    async function shake(rider) {
        if (shaken.has(rider.id))
            return;
        shaken.add(rider.id);
        try {
            await settled();
            await queue;
            await stayOn(rider);
        }
        finally {
            shaken.delete(rider.id);
        }
    }
    async function stayOn(rider) {
        if (!mountOf(rider) || !rider.actor)
            return;
        const label = game.i18n?.localize?.("WILDPATH.COMMON.FallingOff") ?? "Falling Off";
        const self = { actorRef: rider.actor.uuid, tokenId: rider.id, sceneId: rider.parent.id };
        await runAuthorityAction({ coordinator: coordinator, resolveAction: resolveAction, logger, senderUserId: String(game.user?.id),
            resolutionId: `falling-off:${rider.actor.uuid}:${++sequence}`, label, actorRef: rider.actor.uuid,
            source: { tokenId: rider.id, sceneId: rider.parent.id }, target: self,
            definition: { schemaVersion: 1, id: "action:falling-off", label, costs: { allOf: [] }, metadata: { sourceless: true }, mount: "off",
                save: { ability: "agility", dc: { value: 10 } },
                effects: [{ id: "fell-off", type: "condition", conditionId: "prone", saveOutcomePolicy: "failure" }] } });
    }
    /**
     * A controlled mount's place in the turn order: just before its rider's, in the rider's fight, others tied with that rider
     * still ahead of both (`flags.wildpath.before`: WildPathCombat#_sortCombatants). Whether that changed it.
     */
    async function keepOrder(mount, rider) {
        const combat = combatOf(rider, game);
        const own = combatantOf(rider, combat);
        if (!combat || !own)
            return false;
        const initiative = (typeof own.initiative === "number") ? own.initiative + MOUNT_AHEAD : null;
        const flags = { wildpath: { before: own.id } };
        const placed = combatantOf(mount, combat);
        if (!placed)
            await combat.createEmbeddedDocuments("Combatant", [{ tokenId: mount.id, sceneId: mount.parent?.id, actorId: mount.actorId ?? null,
                    hidden: mount.hidden ?? false, initiative, flags }]);
        else if ((initiative !== null) && ((placed.initiative !== initiative) || (placed.flags?.wildpath?.before !== own.id)))
            await placed.update({ initiative, flags });
        else
            return false;
        return true;
    }
    /** An Action with `mount` completed. */
    async function afterResolution({ state }) {
        const definition = state?.actionDefinition;
        if (!state || !definition?.mount || !isActiveGM())
            return;
        const source = await fromUuid(String(state.source?.tokenRef ?? ""));
        const tokenOf = (target) => source?.parent?.tokens.get?.(String(target?.tokenId ?? ""));
        if (!source)
            return;
        if (definition.mount === "on") {
            const mount = tokenOf(completedTargetRefs(state)[0]);
            if (mount)
                await getOn(source, mount);
            return;
        }
        for (const rider of definition.save ? rolledTargets(state, definition).map(target => tokenOf(target)) : [source]) {
            const mount = mountOf(rider);
            if (rider && mount)
                await getOff(rider, mount, { fell: Boolean(definition.save) });
        }
    }
    /** A Token moved: its riders go along, and a rider moved off its mount no longer rides it. */
    async function onTokenUpdated(token, changed = {}, options = {}) {
        if (!isActiveGM())
            return;
        if (options.wildpath?.ofRide)
            forgetUndo(token);
        if (!["x", "y", "elevation", "level"].some(key => key in changed))
            return;
        const mount = mountOf(token);
        if (mount && !moving.has(token.id) && !seated(token, mount))
            await getOff(token, mount);
        // A fall straight down shakes nobody off: what it does to them follows it (falling.mts).
        const shoved = (options.wildpath?.movementKind === "forced") && (("x" in changed) || ("y" in changed));
        await Promise.all(ridersOf(token).map(async (rider) => {
            const followed = follow(rider);
            if (shoved)
                await shake(rider);
            await followed;
        }));
    }
    /**
     * `riders`, left behind as their mount went to another Scene (`mount`, its Token there), after it and onto it, as V14 takes a
     * Token there (Region#teleportTokens): made anew and the old one deleted in one batch. Those that arrived.
     */
    async function bring(riders, mount) {
        const scene = mount.parent;
        const { documents, utils } = globalThis.foundry;
        const data = riders.map(rider => {
            const made = rider.clone({}, { parent: scene });
            const source = made.toObject();
            return { ...source, ...seat(made, mount), _id: scene.tokens.get?.(rider.id) ? utils.randomID() : rider.id, sort: (Number(mount.sort) || 0) + 1,
                flags: { ...source.flags, wildpath: { ...source.flags.wildpath, mount: mount.id } } };
        });
        try {
            // `isUndo`: kept off the GM's undo list, whose Ctrl+Z would delete the rider here, or set a second where the mount left.
            await documents.modifyBatch([{ action: "create", documentName: "Token", parent: scene, data, keepId: true, isUndo: true, wildpath: OF_RIDE },
                { action: "delete", documentName: "Token", parent: riders[0].parent, ids: riders.map(rider => rider.id), isUndo: true,
                    replacements: Object.fromEntries(riders.map((rider, index) => [rider.id, `${scene.uuid}.Token.${data[index]._id}`])) }]);
        }
        catch (error) {
            logger.warn("Wild Path | A mount's riders could not follow it to its new Scene", error);
            return [];
        }
        // V14 only notifies of an operation of the batch the server refused.
        return riders.filter((_rider, index) => scene.tokens.get?.(data[index]._id));
    }
    /** An unlinked rider is another Actor on its new Scene (`from`, now `to`): its ride on `mount`, and its control, name that one. */
    async function renameRider(mount, from, to) {
        const [was, is] = [from.actor.uuid, to.actor.uuid];
        const renamed = (ref) => (ref === `token:${from.id}`) ? `token:${to.id}` : (ref?.replace(was, is) ?? null);
        for (const effect of [...(mount.actor?.effects ?? [])].filter(ridden)) {
            const { controlRef, conditionEffect: { sourceRef, originRef } = {} } = effect.flags?.wildpath ?? {};
            if ((sourceRef !== `token:${from.id}`) && !originRef?.endsWith(was))
                continue;
            await effect.update?.({ "flags.wildpath.conditionEffect.sourceRef": renamed(sourceRef), "flags.wildpath.conditionEffect.originRef": renamed(originRef),
                ...((controlRef === was) ? { "flags.wildpath.controlRef": is } : {}) });
        }
        const controllers = mount.actor?.system?.companion?.controllers ?? [];
        if (controllers.includes(was))
            await mount.actor.update?.({ "system.companion.controllers": controllers.map(ref => ((ref === was) ? is : ref)) });
    }
    /** Either Token gone, or taken to another Scene (`replacements`: its new uuid): its creature's ride is over, but its riders follow a mount there. */
    async function onTokenDeleted(token, { replacements = {} } = {}) {
        if (!isActiveGM())
            return;
        const mount = mountOf(token);
        if (mount)
            for (const effect of rides(mount, token))
                await effect.delete?.();
        const wasRidden = [...(token.actor?.effects ?? [])].some(ridden);
        const taken = (wasRidden || token.flags?.wildpath?.mount) ? replacements[token.id] : null;
        const arrived = taken ? await fromUuid(taken) : null;
        // V14 keeps a Token's id on the next Scene: a mount left behind that comes after would find its rider naming it still.
        if (arrived && arrived.flags?.wildpath?.mount && !mountOf(arrived))
            await forgetMount(arrived);
        const carrier = mountOf(arrived);
        if (carrier && token.actor?.isToken && arrived?.actor)
            await renameRider(carrier, token, arrived);
        const riders = [...(token.parent?.tokens ?? [])].filter(rider => rider.flags?.wildpath?.mount === token.id);
        const along = arrived ? riders.filter(rider => rides(token, rider).length) : [];
        const brought = (arrived && along.length) ? await bring(along, arrived) : [];
        // What it was ridden by stays on a creature that lives on: on its new Token, or a world Actor ridden nowhere else.
        const left = (taken && wasRidden) ? arrived?.actor : (token.actor?.isToken ? null : token.actor);
        if (left && !creatureTokens(left).some(other => ridersOf(other).length)) {
            for (const effect of [...(left.effects ?? [])].filter(ridden))
                await effect.delete?.();
        }
        for (const rider of riders)
            if (!brought.includes(rider))
                await getOff(rider, token);
        // Its own ride: a world Actor lives on without this Token; an unlinked rider's effects went with it.
        if (token.flags?.wildpath?.mount && !token.actor?.isToken)
            await endOffMount(token);
    }
    /**
     * A Token made here (placed, pasted, or its deletion undone), never one on its way from another Scene (V14 makes it with its
     * id kept, before the old one goes: onTokenDeleted sees to that). A mount it names that its creature doesn't ride, and a
     * ride of its creature with nobody on it, go without a dismount: nothing moves or falls. Its hook runs with every Token
     * made along with it in place.
     * shortcut: a pasted linked rider passes for its original; upgrade when a ride names its rider's Token.
     */
    function onTokenCreated(token, { keepId = false, isUndo = false, wildpath } = {}) {
        if (!isActiveGM() || (keepId && !isUndo) || wildpath?.ofRide)
            return Promise.resolve();
        return tidy(async () => {
            const mount = mountOf(token);
            if (token.flags?.wildpath?.mount && !(mount && rides(mount, token).length))
                await forgetMount(token);
            await endEmptyRide(token);
        });
    }
    /** A Scene became the active one: what its linked creatures still carry of a ride on the last one ends. */
    function onSceneActivated(scene) {
        if (!isActiveGM())
            return Promise.resolve();
        return tidy(async () => {
            for (const token of [...(scene.tokens ?? [])]) {
                if (!token.actorLink)
                    continue;
                await endEmptyRide(token);
                await endOffMount(token);
            }
        });
    }
    /** `scene`'s Tokens that name a mount, and those mounts. */
    function ridesOn(scene) {
        const riders = [...(scene.tokens ?? [])].filter(token => token.flags?.wildpath?.mount);
        return { riders, mounts: new Set(riders.map(mountOf).filter((mount) => Boolean(mount))) };
    }
    /**
     * A Scene made with its Tokens (duplicated, imported), for which V14 calls no createToken: the copies keep their ids, so a
     * rider there names the copied mount. As pasted ones do, they forget the ride, which goes on where it was.
     */
    function onSceneCreated(scene) {
        if (!isActiveGM())
            return Promise.resolve();
        return tidy(async () => {
            const { riders, mounts } = ridesOn(scene);
            for (const rider of riders)
                await forgetMount(rider);
            for (const mount of mounts)
                await endEmptyRide(mount);
        });
    }
    /** A Scene deleted with its Tokens, for which V14 calls no deleteToken: a linked mount ridden nowhere else is free, a linked rider off it. */
    function onSceneDeleted(scene) {
        if (!isActiveGM())
            return Promise.resolve();
        return tidy(async () => {
            const { riders, mounts } = ridesOn(scene);
            for (const mount of mounts)
                if (mount.actorLink)
                    await endEmptyRide(mount);
            for (const rider of riders)
                if (rider.actorLink)
                    await endOffMount(rider);
        });
    }
    /** Prone on either shakes the rider, and death ends the ride. */
    async function onEffectCreated(effect) {
        const statuses = [...(effect.statuses ?? [])];
        if (!isActiveGM() || !effect.parent || !statuses.some(status => ["prone", "dead"].includes(status)))
            return;
        const dead = statuses.includes("dead");
        // Already Prone (another source's instance): nothing knocks it down again.
        if (!dead && [...(effect.parent.effects ?? [])].some(other => (other !== effect) && [...(other.statuses ?? [])].includes("prone")))
            return;
        // Prone where it is now: a Token left on an earlier Scene asks no save.
        const tokens = (dead ? creatureTokens(effect.parent) : [creatureToken(effect.parent, game)].filter(Boolean));
        const riders = tokens.flatMap(token => [...(mountOf(token) ? [token] : []), ...ridersOf(token)]);
        for (const rider of riders) {
            const mount = mountOf(rider);
            if (!mount)
                continue;
            if (dead)
                await getOff(rider, mount, { fell: true });
            else
                await shake(rider);
        }
    }
    /** The `ridden` effect ended, by whatever ended it: its rider gets off. */
    async function onEffectDeleted(effect) {
        if (!isActiveGM() || !effect.parent || !effect.flags?.wildpath?.conditionEffect?.metadata?.ridden)
            return;
        for (const mount of creatureTokens(effect.parent)) {
            for (const rider of ridersOf(mount))
                if (!rides(mount, rider).length)
                    await getOff(rider, mount);
        }
    }
    /** The rider a mount follows in the turn order: the one controlling it, or null. */
    const riderControlling = (mount) => ridersOf(mount).find(each => controlledBy(mount, each)) ?? null;
    /** A place in the turn order set or changed: a controlled mount's follows its rider's (one rider's: two would move it without end). */
    async function onInitiative(combatant) {
        const token = combatant.token;
        if (!isActiveGM() || !token)
            return;
        for (const mount of [mountOf(token), token]) {
            const rider = mount && riderControlling(mount);
            if (rider)
                await keepOrder(mount, rider);
        }
    }
    return { afterResolution, catchUp, onTokenUpdated, onTokenCreated, onTokenDeleted, onSceneActivated, onSceneCreated, onSceneDeleted, onEffectCreated, onEffectDeleted, onInitiative, riderControlling };
}
