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
const LEAP = 10;
/** 2024: landing in Difficult Terrain takes a DC 10 Acrobatics check, or the creature falls Prone. */
const LANDING_DC = 10;
/**
 * Where a click at `point` lands `token` in one straight jump, or why not (a lang key): too far, somebody there, something in
 * the way, or more movement than it has. Outside an encounter there is room for a run-up and nothing is spent.
 */
export function jumpLanding(token, { feet: leap }) {
    const clear = straightWay(token.object, "jump");
    const tracked = movementTracked(token.actor);
    const from = { x: token._source.x, y: token._source.y };
    const left = tracked ? movementLeft({ actor: token.actor, grid: token.parent.grid }) : Infinity;
    return (point) => {
        const landing = teleportDestination({ token: token, point, distance: Infinity });
        if (!landing.ok)
            return { ok: false, key: `WILDPATH.TELEPORT.${landing.code}` };
        const to = landing.position;
        if ((to.x === from.x) && (to.y === from.y))
            return { ok: false, key: "WILDPATH.JUMP.Here" };
        const { distance } = token.parent.grid.measurePath([from, to]);
        const jump = (leap || !tracked) ? null : jumpCheck(token, { origin: from, waypoints: [{ ...to, action: "jump" }] });
        const tooFar = leap ? (distance > leap) : tracked ? Boolean(jump?.tooFar) : (distance > (jumpDistance(token.actor)?.running ?? 0));
        if (tooFar)
            return { ok: false, key: "WILDPATH.JUMP.TooFar" };
        if ((leap ? Math.min(distance, LEAP) : distance - (jump?.saved ?? 0)) > left)
            return { ok: false, key: "WILDPATH.JUMP.NoMovement" };
        return clear(to) ? landing : { ok: false, key: "WILDPATH.JUMP.Blocked" };
    };
}
/** The place its player clicks to jump to, or null when cancelled. */
export async function chooseJump(token, rule) {
    const { game, ui } = globalThis;
    const landingAt = jumpLanding(token, rule);
    const reach = jumpDistance(token.actor);
    ui.notifications.info(noticeText(rule.feet ? game.i18n.format("WILDPATH.JUMP.PlaceWithin", { feet: rule.feet })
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
    if (feet && !(await leapGiven(actor, feet)))
        return false;
    await token.move([{ x: to.x, y: to.y, action: "jump" }], { method: "dragging" });
    await token.object?.movementAnimationPromise;
    if ((token._source.x !== Math.round(to.x)) || (token._source.y !== Math.round(to.y)))
        return false;
    if (feet || !difficultHere(token))
        return true;
    const total = countedRollTotal(await actor?.rollTest?.({ skill: "acrobatics", judged: true }));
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
