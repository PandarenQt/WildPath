/**
 * A hold with a body (a hold's `metadata.holder: {name?, ac, hp, img?, ruleElements?}`, validated in action-definitions'
 * hold metadata): a Net, a homebrew bola or animated chain, anything a creature escapes by destroying it. When such an
 * effect lands on a creature, the active GM makes the body an object (`objectActorData`, as a wall's sections are) and
 * puts an unlinked Token of it over the creature, flagged `holds: {effectUuid, tokenId}` (the hold, and the held
 * creature's Token) and `leavesAtDeath`. It does so as the effect is created or updated: a status condition's first
 * instance is made bare by Actor#toggleStatusEffect and gets its WildPath flags (and `holder`) in an update after, and a
 * hold enabled later gets its body then. The link is the Token flag only:
 * - the Token gone (at 0 Hit Points through the death settle step, or deleted by hand) ends the hold, and with
 *   `escapeEndsAll` the rest of its group (effectGroupKey), then deletes its Actor;
 * - the hold gone (escaped, freed, dispelled, expired) deletes its Token, which then deletes its Actor.
 * Each side finds the other gone and stops, so each runs once. A flagged Token gives no cover and holds no space
 * (liesOnCreature): it lies on its creature.
 * shortcut: the body does not follow its creature through a forced move, nor go with the held creature's Token; upgrade
 * when play needs one.
 */
import { objectActorData } from "./foundry-v14-persistent-areas.mjs";
import { creatureTokens } from "./foundry-v14-creature-tokens.mjs";
import { endsWithHold } from "../helpers/common-actions.mjs";
const holderOf = (effect) => effect.flags?.wildpath?.conditionEffect?.metadata?.holder ?? null;
export function createFoundryHolders({ game, fromUuid = globalThis.fromUuid }) {
    const isActiveGM = () => Boolean(game.user?.id) && (game.users?.activeGM?.id === game.user?.id);
    const bodies = (effect) => [...new Set(creatureTokens(effect.parent).map(token => token.parent))]
        .flatMap(scene => [...(scene?.tokens ?? [])]).filter(token => token.flags?.wildpath?.holds?.effectUuid === effect.uuid);
    // A body being made: a second update of its hold arriving meanwhile makes no second one.
    const making = new Set();
    /**
     * A hold with a body there and enabled (created or updated): its object Actor, and its Token over the creature (on an
     * active Scene first), once.
     */
    async function onEffectChanged(effect) {
        const holder = holderOf(effect);
        if (!holder || effect.disabled || !effect.uuid || !isActiveGM() || making.has(effect.uuid) || bodies(effect).length)
            return;
        const tokens = creatureTokens(effect.parent);
        const held = tokens.find(token => token.parent?.active) ?? tokens[0];
        const scene = held?.parent;
        if (!held || !scene)
            return;
        const uuid = effect.uuid;
        making.add(uuid);
        try {
            await makeBody(effect, uuid, holder, held, scene);
        }
        finally {
            making.delete(uuid);
        }
    }
    async function makeBody(effect, uuid, holder, held, scene) {
        const name = holder.name || effect.name || "";
        const { CONFIG } = globalThis;
        const actor = await CONFIG?.Actor?.documentClass?.create(objectActorData(holder, name));
        if (!actor)
            return;
        const flags = { holds: { effectUuid: uuid, tokenId: held.id }, leavesAtDeath: true };
        const token = await actor.getTokenDocument({ name, x: held.x, y: held.y, width: held.width ?? 1, height: held.height ?? 1,
            elevation: held.elevation ?? 0, ...(held.level ? { level: held.level } : {}), flags: { wildpath: flags } }, { parent: scene });
        await scene.createEmbeddedDocuments("Token", [token.toObject()]);
        // The hold ended while its body was being made: its deletion found no body to remove.
        if (!(await fromUuid?.(uuid)))
            await onEffectDeleted(effect);
    }
    /** A hold with a body ended: its Token goes (onTokenDeleted then deletes its Actor). */
    async function onEffectDeleted(effect) {
        if (!holderOf(effect) || !effect.uuid || !isActiveGM())
            return;
        const byScene = new Map();
        for (const token of bodies(effect))
            if (token.parent)
                byScene.set(token.parent, [...(byScene.get(token.parent) ?? []), token.id]);
        for (const [scene, ids] of byScene)
            await scene.deleteEmbeddedDocuments("Token", ids);
    }
    /** A body's Token gone: its hold (and with `escapeEndsAll` its group) ends, and its Actor goes. */
    async function onTokenDeleted(token) {
        const holds = token.flags?.wildpath?.holds;
        if (!holds || !isActiveGM())
            return;
        const effect = await fromUuid?.(holds.effectUuid);
        const actor = effect?.parent;
        if (effect?.id && actor?.deleteEmbeddedDocuments) {
            await actor.deleteEmbeddedDocuments("ActiveEffect", [effect.id, ...endsWithHold(actor.effects ?? [], effect)]);
        }
        if (token.actorId && ![...(token.parent?.tokens ?? [])].some(other => (other.id !== token.id) && (other.actorId === token.actorId))) {
            await game.actors?.get?.(token.actorId)?.delete?.();
        }
    }
    return { onEffectChanged, onEffectDeleted, onTokenDeleted };
}
