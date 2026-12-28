import { createFoundryV14TacticalGridAdapter } from "../adapters/foundry-v14-tactical-grid-adapter.mjs";
import { fieldsToFeet } from "../helpers/grid-footprints.mjs";
import { observersLeftBehind } from "../helpers/movement-transition.mjs";
import { areaCovers, areaFields, sceneAreas } from "../adapters/foundry-v14-persistent-areas.mjs";
import { rulesVersion } from "../helpers/rules-version.mjs";
import { economyResourcesFromActorResources, resolvePaymentOptions } from "../helpers/action-economy.mjs";
import { dragPolicy } from "../adapters/foundry-v14-carry.mjs";
import { foundryOffsetToGridField } from "../adapters/foundry-v14-tactical-grid-adapter.mjs";
import { jumpCheck } from "../adapters/foundry-v14-jump.mjs";
import { movementTracked } from "../helpers/combat.mjs";
import { willingCostMultiplier } from "../helpers/movement-modes.mjs";
import { onGround, perceives } from "../helpers/senses.mjs";
;
const globals = globalThis;
const leftBehind = observersLeftBehind;
/** The Token's positions along the path to `last`: its waypoints, and each grid step between them, from the start. */
function pathPositions(token, last) {
    const source = token.document.toObject(true);
    const waypoints = [];
    for (let waypoint = last; waypoint; waypoint = waypoint.previous)
        waypoints.unshift(waypoint);
    const size = globals.canvas.grid.size;
    return waypoints.flatMap((waypoint, index) => {
        const from = waypoints[index - 1] ?? waypoint;
        const steps = Math.max(1, Math.ceil(Math.max(Math.abs(waypoint.x - from.x), Math.abs(waypoint.y - from.y)) / size));
        return Array.from({ length: steps + (index ? 0 : 1) }, (_, offset) => offset + (index ? 1 : 0)).map(step => ({ ...source,
            ...token.getSnappedPosition({ x: from.x + ((waypoint.x - from.x) * step / steps), y: from.y + ((waypoint.y - from.y) * step / steps) }) }));
    });
}
/**
 * The lasting areas that act on a creature (with triggers: Burning Ground, not a Daylight) that the path walks into,
 * not covering its start. Areas hidden from Players are named to the GM only.
 */
function areasEntered(token, positions) {
    const document = token.document;
    const scene = (token.document.parent ?? { regions: [] });
    const [start, ...rest] = positions;
    const visible = (region) => globals.game.user?.isGM || (region.visibility === globals.CONST.REGION_VISIBILITY.ALWAYS);
    const covers = areaCovers;
    return sceneAreas(scene).filter(({ region, flag }) => {
        if (!visible(region) || !flag.persistence?.triggers?.length)
            return false;
        // Only the dragged Token's own aura moves with it, and areaCovers answers that one without its fields.
        const fields = areaFields(flag, scene);
        const inside = (position) => covers(flag, document, { fields, position });
        return (!start || !inside(start)) && rest.some(inside);
    }).map(({ region }) => region.name ?? "?");
}
/**
 * The hostile creatures around a dragged Token and where they stand, without one whose reaction needs to see it and can't
 * whatever the light and walls on the way (Blinded, or the mover Invisible, without a sense that reaches): the label is
 * redrawn at each mouse move, so they are kept until a rule moves (a Token moved, a creature prepared: WildPathActor's rules tick).
 */
const HOSTILES = new WeakMap();
function hostilesAround(document) {
    const version = rulesVersion();
    const kept = HOSTILES.get(document);
    if (kept?.version === version)
        return kept;
    const observers = (globals.game.wildpath?.reactionServices?.({ scene: document.parent, token: document })?.movement?.observers ?? [])
        .filter(observer => observer.context?.hostile && (!observer.needsSight || perceives(observer.token.actor, document.actor, { distance: fieldsToFeet(observer.reachFields, document.parent?.grid?.distance),
        grounded: onGround(document) })));
    const adapter = createFoundryV14TacticalGridAdapter({ scene: document.parent });
    const footprints = new Map(observers.flatMap(observer => {
        const result = adapter.tokenToFootprint(observer.token, { position: observer.token.toObject(true) });
        return result.ok && result.footprint ? [[observer.id, { id: observer.id, footprint: result.footprint, reachFields: observer.reachFields }]] : [];
    }));
    const entry = { version, observers, footprints };
    HOSTILES.set(document, entry);
    return entry;
}
/** The hostile creatures, still with their Reaction, whose reach the path leaves. Hidden ones only for the GM. */
function opportunityThreats(token, positions) {
    const document = token.document;
    const hostiles = hostilesAround(document);
    const observers = hostiles.observers.filter(observer => 
    // As the reaction itself is paid: its own Reaction or an extra one for this (a Hydra's heads).
    (resolvePaymentOptions({ cost: { capability: "reaction", amount: 1 }, action: { tags: ["opportunity"] },
        resources: economyResourcesFromActorResources(observer.token.actor?.system ?? {}) }).options.length > 0)
        && (globals.game.user?.isGM || (!observer.token.hidden && (observer.token.object?.visible !== false))));
    if (!observers.length)
        return [];
    const adapter = createFoundryV14TacticalGridAdapter({ scene: document.parent });
    const path = positions.flatMap(position => {
        const result = adapter.tokenToFootprint(document, { position });
        return result.ok && result.footprint ? [result.footprint] : [];
    });
    const footprints = observers.flatMap(observer => hostiles.footprints.get(observer.id) ?? []);
    const ids = new Set(leftBehind(path, footprints));
    return observers.filter(observer => ids.has(observer.id)).map(observer => observer.token.name ?? "?");
}
/** What a move along `positions` would bring, in words: Opportunity Attacks and lasting areas entered. */
export function movementWarnings(token, positions) {
    const { i18n } = globals.game;
    return [...opportunityThreats(token, positions).map(name => i18n.format("WILDPATH.RULER.Threat", { name })),
        ...areasEntered(token, positions).map(name => i18n.format("WILDPATH.RULER.Area", { name }))];
}
/** The planned part of a path to `last`, whose waypoints before it are the turn's moves already made and paid. */
function plannedPart(last) {
    const waypoints = [];
    let origin = last;
    for (; origin?.previous && (origin.stage !== "passed"); origin = origin.previous)
        waypoints.unshift(origin);
    return { origin: origin ?? last, waypoints };
}
/** Use the WildPath Token ruler (at init). */
export function registerTokenRuler() {
    const { TokenRuler } = globals.foundry.canvas.placeables.tokens;
    class WildPathTokenRuler extends TokenRuler {
        static WAYPOINT_LABEL_TEMPLATE = "systems/wildpath/templates/hud/waypoint-label.hbs";
        _getWaypointLabelContext(waypoint, state) {
            const context = super._getWaypointLabelContext(waypoint, state);
            if (!context || waypoint.next)
                return context;
            const { i18n } = globals.game;
            const value = this.token.actor?.system?.resources?.movement?.value;
            // Without a grid the authority charges whole feet (authorizeGridlessMovement).
            const { origin, waypoints } = plannedPart(waypoint);
            // As the authority: a jump has a length only in an encounter.
            const jumps = movementTracked(this.token.actor) ? jumpCheck(this.token.document, { origin, waypoints }) : null;
            const planned = waypoint.measurement.cost - (waypoints.length ? origin.measurement?.cost ?? 0 : 0) - (jumps?.saved ?? 0);
            const cost = globals.canvas.grid.isGridless ? Math.floor(planned) : planned;
            const tooFar = globals.game.user?.isGM ? null : jumps?.tooFar;
            const left = Number.isFinite(value) && Number.isFinite(cost) ? value - cost : null;
            return { ...context, wildpath: {
                    ...(left === null ? {} : { left: left < 0 ? i18n.localize("WILDPATH.RULER.Over")
                            : i18n.format("WILDPATH.RULER.Left", { distance: Math.round(left * 100) / 100, units: globals.canvas.grid.units }), over: left < 0 }),
                    threats: [...(tooFar ? [i18n.format("WILDPATH.RULER.Jump", { limit: Math.floor(tooFar.limit), units: globals.canvas.grid.units })] : []),
                        ...movementWarnings(this.token, pathPositions(this.token, waypoint))]
                } };
        }
    }
    globals.CONFIG.Token.rulerClass = WildPathTokenRuler;
    // Foundry's own cost of these moves, on the ruler: what the authority charges, the mode's extra feet beside the terrain's
    // and those of a creature it drags.
    // shortcut: V14 costs a larger Token space by space and takes the median, so its ruler can show a drag a step early;
    // upgrade when the ruler shows the authority's own cost.
    for (const mode of ["walk", "jump", "crawl", "swim", "climb", "fly", "burrow"]) {
        const action = globals.CONFIG.Token.movement.actions[mode];
        if (action)
            action.getCostFunction = token => {
                const extra = willingCostMultiplier(mode, token.actor) - 1;
                const drags = dragPolicy(token);
                const dragged = (to) => {
                    const { field } = foundryOffsetToGridField(to, { scene: token.parent });
                    return Boolean(field && drags?.([field]));
                };
                return (cost, _from, to, distance) => cost + (distance * (extra + ((drags && dragged(to)) ? 1 : 0)));
            };
    }
}
