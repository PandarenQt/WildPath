import { placeLanding } from "./area-placement.mjs";
import { jumpCheck, jumpDistance } from "../adapters/foundry-v14-jump.mjs";
import { movementLeft } from "../adapters/foundry-v14-movement-adapter.mjs";
import { teleportDestination } from "../adapters/foundry-v14-teleport.mjs";
import { difficultTerrainPolicy } from "../adapters/foundry-v14-terrain.mjs";
import { createFoundryV14TacticalGridAdapter } from "../adapters/foundry-v14-tactical-grid-adapter.mjs";
import { straightWay } from "../adapters/foundry-v14-walk-path.mjs";
import { movementTracked } from "../helpers/combat.mjs";
import { noticeText } from "../helpers/gm-notice.mjs";
import { countedRollTotal } from "../helpers/rolls.mjs";
/** 2024: landing in Difficult Terrain takes a DC 10 Acrobatics check, or the creature falls Prone. */
const LANDING_DC = 10;
/**
 * Where a click at `point` lands `token` in one straight jump, or why not (a lang key): too far, somebody there, something in
 * the way, or more movement than it has. Outside an encounter there is room for a run-up and nothing is spent. On a grid whom
 * it may land on is the way's to say (straightWay), as for any move: a corpse is in nobody's way, and one unseen isn't told of.
 */
export function jumpLanding(token, { feet: leap }) {
    const stops = straightWay(token.object, "jump");
    const tracked = movementTracked(token.actor);
    const gridless = token.parent.grid.isGridless === true;
    const from = { x: token._source.x, y: token._source.y };
    const left = tracked ? movementLeft({ actor: token.actor, grid: token.parent.grid }) : Infinity;
    return (point) => {
        const landing = teleportDestination({ token: token, point, distance: Infinity, occupied: !gridless });
        if (!landing.ok)
            return { ok: false, key: `WILDPATH.TELEPORT.${landing.code}` };
        const { x, y } = gridless ? landing.position : token.object.getSnappedPosition(landing.position);
        const to = { x: Math.round(x), y: Math.round(y) };
        if ((to.x === from.x) && (to.y === from.y))
            return { ok: false, key: "WILDPATH.JUMP.Here" };
        const { distance } = token.parent.grid.measurePath([from, to]);
        // Judged with the leap it is about to pay for: another one already this turn leaves it its own length.
        const jump = tracked ? jumpCheck(token, { origin: from, waypoints: [{ ...to, action: "jump" }], leap: leap ?? 0 }) : null;
        const tooFar = tracked ? Boolean(jump?.tooFar) : (distance > (leap ?? jumpDistance(token.actor)?.running ?? 0));
        if (tooFar)
            return { ok: false, key: "WILDPATH.JUMP.TooFar" };
        if (distance - (jump?.saved ?? 0) > left)
            return { ok: false, key: "WILDPATH.JUMP.NoMovement" };
        const stopped = stops(to);
        return stopped ? { ok: false, key: (stopped === "taken") ? "WILDPATH.TELEPORT.Occupied" : "WILDPATH.JUMP.Blocked" } : { ok: true, position: to };
    };
}
/** The place its player clicks to jump to, or null when cancelled. */
export async function chooseJump(token, rule) {
    const { game, ui } = globalThis;
    const landingAt = jumpLanding(token, rule);
    const reach = jumpDistance(token.actor);
    // A leap is once a turn: after it, this one goes only its own length.
    const { x, y } = token._source;
    const leapt = Boolean(rule.feet && movementTracked(token.actor)
        && jumpCheck(token, { origin: { x, y }, waypoints: [{ x, y, action: "jump" }], leap: rule.feet })?.leapt);
    ui.notifications.info(noticeText((rule.feet && !leapt) ? game.i18n.format("WILDPATH.JUMP.PlaceWithin", { feet: rule.feet })
        : game.i18n.format("WILDPATH.JUMP.Place", { running: Math.floor(reach?.running ?? 0), standing: Math.floor(reach?.standing ?? 0) })));
    const placed = await placeLanding({ token: token, hint: null, landingAt });
    const landing = placed && landingAt(placed.points[0]);
    return landing?.ok ? landing.position : null;
}
/** Wait until the GM's client has given `actor` a paid jump of `feet`; false when it never came (the Action was stopped). */
async function leapGiven(actor, feet) {
    for (let tries = 0; tries < 100; tries++) {
        if ((jumpDistance(actor)?.leap ?? 0) >= feet)
            return true;
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    return false;
}
/** Jump to `to`; whether it landed there. Landing in Difficult Terrain rolls its check (not Baldur's Gate 3's jump). */
export async function jumpTo(token, to, { feet }) {
    const { actor } = token;
    const { game } = globalThis;
    if (feet && !(await leapGiven(actor, feet)))
        return false;
    await token.move([{ x: to.x, y: to.y, action: "jump" }], { method: "dragging" });
    await token.object?.movementAnimationPromise;
    if ((token._source.x !== Math.round(to.x)) || (token._source.y !== Math.round(to.y)))
        return false;
    if (feet || !difficultHere(token))
        return true;
    const total = countedRollTotal(await actor?.rollTest?.({ skill: "acrobatics", judged: true, reason: game.i18n.localize("WILDPATH.JUMP.Landing") }));
    if ((total !== null) && (total < LANDING_DC))
        await actor?.toggleStatusEffect?.("prone", { active: true });
    return true;
}
function difficultHere(token) {
    const policy = difficultTerrainPolicy(token);
    if (!policy)
        return false;
    if (token.parent.grid.isGridless)
        return policy({ points: [token.getCenterPoint()], defaultAmount: 1 }) !== null;
    const { footprint } = createFoundryV14TacticalGridAdapter({ scene: token.parent }).tokenToFootprint(token);
    return policy({ toFootprint: footprint, defaultAmount: 1 }) !== null;
}
