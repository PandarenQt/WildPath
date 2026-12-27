import { runAuthorityAction } from "./foundry-v14-automation-dispatcher.mjs";
import { creatureToken } from "./foundry-v14-creature-tokens.mjs";
const run = runAuthorityAction;
export function createFoundryTurnDamage({ game, coordinator, resolveAction, logger = console }) {
    let sequence = 0;
    /**
     * `amount` damage of `damageType` to `actor` (its condition's, `label`), resolved by the authority: on its Token in
     * the combat (`token`), else one of its own on any Scene (creatureToken). Without any, it still resolves on the creature
     * (resistances, rescue and dying; no reactions, which need a position). False only when there is no damage.
     */
    async function apply(actor, { amount, expression = null, damageType = null, label = null, token: given = null }) {
        if (!(Number(amount) > 0))
            return false;
        const token = [given, creatureToken(actor, game)].find(candidate => candidate?.parent) ?? null;
        const name = label ? (game.i18n?.localize?.(label) ?? label) : (game.i18n?.localize?.("WILDPATH.CONDITIONS.TurnDamage") ?? "Condition damage");
        const at = token?.parent ? { tokenId: token.id, sceneId: token.parent.id } : {};
        await run({ coordinator, resolveAction, logger, senderUserId: String(game.user?.id), label: name,
            resolutionId: `turn-damage:${actor.uuid}:${++sequence}`, actorRef: actor.uuid,
            source: at, target: { actorRef: actor.uuid, ...at },
            // No range: it is always its own creature's (and a creature with no Token has no position to measure from).
            definition: { schemaVersion: 1, id: "action:condition-damage", label: name, costs: { allOf: [] }, tags: ["condition-damage"], metadata: { sourceless: true },
                targeting: { type: "self" },
                // Its dice, rolled here (Burning's 1d4), else the amount planned.
                damage: [{ id: "condition", expression: expression ?? { type: "constant", value: Number(amount) }, ...(damageType ? { damageType } : {}) }] } });
        return true;
    }
    return { apply };
}
