/**
 * The user's own targets once an Action is done (`Item#use`): let go, so the next Action asks again and never strikes a
 * creature left over from the last one, unless its user keeps them (the `keepTargets` client setting).
 */
import { alliedTokens } from "./foundry-v14-auras.mjs";
function keepsTargets(game) {
    try {
        return game?.settings?.get("wildpath", "keepTargets") === true;
    }
    catch (_error) {
        return false;
    }
}
/** What the last Action let go of that was chosen before it, and the last one refused: a GM's refusal may come after it is let go, or before. */
let last = null;
let refused = null;
/** An Action was refused or cancelled by its authority: the targets chosen before it are chosen again, unless its user has others by now. */
export function targetsAfterRefusal(resolutionId) {
    if (!resolutionId)
        return;
    refused = resolutionId;
    if (last?.resolutionId !== resolutionId)
        return;
    const { tokens } = last;
    last = null;
    if (globalThis.game?.user?.targets?.size)
        return;
    for (const token of tokens)
        if (!token.destroyed)
            token.setTarget(true, { releaseOthers: false });
}
/**
 * Let go of what this user still targets of `aimed`, the Tokens clicked for an Action, and `used`, those chosen before it that it was used on.
 * With `keepTargets` only a friend or `sourceToken` itself of the `aimed` is: the next attack would strike it at once.
 */
export function letGoOfTargets({ aimed = [], used = [], sourceToken = null, resolutionId = null }) {
    const { game } = globalThis;
    const kept = keepsTargets(game);
    const clicked = new Set(aimed), chosen = (kept || (resolutionId && (resolutionId === refused))) ? [] : [...used];
    last = resolutionId ? { resolutionId, tokens: chosen.filter(token => !clicked.has(token) && game?.user?.targets?.has(token)) } : null;
    for (const token of new Set([...clicked, ...chosen])) {
        if (!game?.user?.targets?.has(token))
            continue;
        if (kept && (token.document !== sourceToken) && !alliedTokens(sourceToken, token.document))
            continue;
        token.setTarget(false, { releaseOthers: false });
    }
}
