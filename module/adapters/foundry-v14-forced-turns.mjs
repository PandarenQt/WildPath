/**
 * Forced turns: what a `Compel` with `forced` (rule-elements.md) makes its creature do, the active GM carries out as that
 * creature's turn starts, once the GM agrees: it moves as its `move` directs, on its own Speed and like any move of its own
 * (Opportunity Attacks, areas, terrain; with `dash`, having Dashed), then makes one attack on the creature its `attack` directs, paid like any it uses.
 * With `reaction` it moves at once instead, as the effect lands, for its Reaction. With `saves` it then repeats a save.
 * Everyone reads that it was forced; skipped, nothing is spent and its turn is its own (its other Compel rules still hold).
 */
import { actionUnavailableReason } from "../helpers/action-bar-context.mjs";
import { actionDefinitionFromAction } from "../helpers/action-definitions.mjs";
import { ATTACK_POOL, chooseClickAttack, isPlainWeaponAttack } from "../helpers/click-attack.mjs";
import { commonAction, reactionMove } from "../helpers/common-actions.mjs";
import { gmNotice } from "../helpers/gm-notice.mjs";
import { freeMovementFeet, movementAllowance, willingCostMultiplier, willingMode } from "../helpers/movement-modes.mjs";
import { plannedStepFeet } from "../helpers/movement-paths.mjs";
import { COMPEL_HEADINGS } from "../helpers/rule-elements.mjs";
import { rangeBandForDistance } from "../resolvers/action-pipeline-resolver.mjs";
import { WILDPATH } from "../config.mjs";
import { rollAmount } from "./foundry-digital-roll-provider.mjs";
import { tokenDistance } from "./foundry-v14-auras.mjs";
import { creatureToken, deadCreature, ownTurnCombat } from "./foundry-v14-creature-tokens.mjs";
import { anchorsOf, compelledBy, visibleCreatures } from "./foundry-v14-fear.mjs";
import { forcedDestination, forcedStepBlocker, randomOrigin } from "./foundry-v14-forced-movement.mjs";
import { movementLeft, voluntaryMovementPolicies } from "./foundry-v14-movement-adapter.mjs";
import { placeContext } from "./foundry-v14-senses.mjs";
import { centreOf, createFoundryV14TacticalGridAdapter } from "./foundry-v14-tactical-grid-adapter.mjs";
import { sceneCollision } from "./foundry-v14-walls.mjs";
import { walkBest } from "./foundry-v14-walk-path.mjs";
import { weaponLostToForm } from "../helpers/transformations.mjs";
/** How far apart two Tokens are where they are stored, not where a walk is still being drawn. */
const feetApart = (token, other) => tokenDistance(token, other, { committed: true });
const conditions = WILDPATH.CONDITIONS;
const incapacitated = (actor) => [...(actor.statuses ?? [])].some(status => conditions[status]?.endsConcentration);
/** How far from as directed `distance` feet from what a move is measured from is: the least is where the creature goes. */
const MISSES = Object.freeze({ away: distance => -distance, toward: distance => distance,
    within: (distance, feet) => Math.max(distance - feet, 0), outside: (distance, feet) => Math.max(feet - distance, 0) });
/** How badly a place, `to` from where it starts, serves a creature sent off in a direction: farther along is better, a detour to the side a little worse. */
const missesHeading = ([right, down], to) => {
    const length = Math.hypot(right, down);
    return (Math.abs((to.x * down) - (to.y * right)) / (4 * length)) - (((to.x * right) + (to.y * down)) / length);
};
/**
 * The places `token` walks through to go as `move` directs, at most `most` feet: on a grid the way to the reachable field
 * nearest to what is directed, else (and in a random direction) the straight line until something stops it. Null: it stays.
 * shortcut: "the safest route" is the shortest one, as nothing tells a lasting area's harm beforehand; the GM is asked first.
 */
async function forcedWay(token, { move, feet = 0, heading, from, most, game }) {
    const sent = heading ? COMPEL_HEADINGS[heading] : null;
    const scene = token.parent;
    const collides = sceneCollision(scene, { token: token });
    // It never leaves the map, as nothing that moves it does (forcedStepBlocker).
    const onMap = (point) => scene.dimensions?.sceneRect?.contains(point.x, point.y) ?? true;
    if ((move !== "random") && !scene.grid.isGridless)
        return walkBest({ token: { document: token,
                getSnappedPosition: point => token.getSnappedPosition(point),
                constrainMovementPath: ([start, end]) => {
                    const [here, there] = [token.getCenterPoint(start), token.getCenterPoint(end)];
                    return [[], (onMap(here) && !onMap(there)) || Boolean(collides(here, there, { type: "move" }))];
                } },
            targets: (sent ? [token] : from).map(document => ({ document })), most,
            value: (distance, point) => sent ? missesHeading(sent, { x: point.x - token.x, y: point.y - token.y }) : MISSES[move](distance, feet) });
    const start = { x: token.x, y: token.y };
    const anchor = [...from].sort((a, b) => feetApart(token, a) - feetApart(token, b))[0];
    const distance = anchor ? feetApart(token, anchor) ?? 0 : 0;
    const goes = { random: most, heading: most, away: most, toward: distance, within: distance - feet, outside: feet - distance }[move] ?? 0;
    if (goes <= 0)
        return null;
    // A heading goes away from a point straight behind it.
    const own = sent ? token.getCenterPoint(start) : null;
    const origin = own ? { x: own.x - (sent[0] * 1000), y: own.y - (sent[1] * 1000) }
        : (move === "random") ? await randomOrigin(token, game) : centreOf(anchor);
    if (!origin)
        return null;
    const stops = forcedStepBlocker(scene, token, { collides });
    const gridFeet = Number(scene.grid.distance) || 5;
    const { transitionPolicy, stepCostPolicy } = voluntaryMovementPolicies(token, { elevation: token.elevation ?? 0 });
    const adapter = createFoundryV14TacticalGridAdapter({ scene: scene });
    const footprintAt = (position) => adapter.tokenToFootprint(token, { position: { elevation: token.elevation ?? 0, ...position } }).footprint;
    let spent = 0;
    const blocked = (from, to, position, before) => {
        if (stops(from, to, position))
            return true;
        const [fromFootprint, toFootprint] = [footprintAt(before), footprintAt(position)];
        // Without a grid it goes a foot a step (forcedDestination).
        const defaultAmount = scene.grid.isGridless ? 1 : (fromFootprint && toFootprint)
            ? plannedStepFeet(fromFootprint.anchor, toFootprint.anchor, toFootprint.topology, scene.grid) : gridFeet;
        const step = { fromFootprint, toFootprint, movementKind: "voluntary", movementMode: token.movementAction ?? "walk",
            transitionIndex: 0, defaultAmount, path: { anchors: [0, 1, 2] }, ...(scene.grid.isGridless ? { points: [to] } : {}) };
        if (transitionPolicy?.(step)?.ok === false)
            return true;
        spent += stepCostPolicy?.(step)?.amount ?? defaultAmount;
        return spent > most;
    };
    const end = forcedDestination(token, origin, Math.ceil(Math.min(goes, most) / gridFeet), { toward: ["toward", "within"].includes(move), blocked });
    return end && [start, end];
}
export function createFoundryForcedTurns({ game, coordinator, logger = console, ask = askGM, use = async () => null, repeatSaves = async () => null }) {
    const localize = (key) => game.i18n?.localize?.(key) ?? key;
    /** Tells the table that `token` is forced (its GM alone for a hidden one). */
    async function tell(token, data) {
        const { ChatMessage, foundry } = globalThis;
        await ChatMessage?.create({ speaker: ChatMessage.getSpeaker({ token }), content: `<p>${foundry.utils.escapeHTML(game.i18n?.format?.("WILDPATH.FORCED.Told", data) ?? "")}</p>` }, token.hidden ? { messageMode: "gm" } : {});
    }
    /** How it moves: a Prone creature that can't stand crawls. */
    const modeOf = (token) => willingMode(token.movementAction ?? "walk", token.actor);
    const left = (token) => movementLeft({ actor: token.actor, movementMode: modeOf(token), grid: token.parent?.grid, game });
    /** Moves `token` at most its movement left, and what `cap` feet of it bring; whether it moved. */
    async function go(token, way, cap = Infinity) {
        const mode = modeOf(token);
        const most = Math.min(left(token), cap / willingCostMultiplier(mode, token.actor));
        const points = (most > 0) ? await forcedWay(token, { ...way, most, game }) : null;
        if (!points)
            return false;
        // Its own x and y still show the place it left while its walk is drawn.
        const { x, y } = token._source;
        await token.move(points.slice(1).map(point => ({ ...point, action: mode })), { method: "dragging" });
        return (token._source.x !== x) || (token._source.y !== y);
    }
    /**
     * Its rule's move, having Dashed first with `dash` and stood up from Prone; `reaction`, for that Action and within the feet
     * it gives. Then the save it repeats. Whether it moved: with nowhere to go, or its Speed 0, it spends nothing.
     * shortcut: one on a mount gets off it as it goes, without the half Speed Dismount takes; use that once `use` waits for its landing.
     */
    async function move(token, effect, rule, reaction = null) {
        const actor = token.actor;
        const unmeasured = ["random", "heading"].includes(rule.move);
        const from = unmeasured ? [] : anchorsOf(token, effect, rule);
        if (!unmeasured && !from.length)
            return false;
        const way = { move: rule.move, from, ...(rule.feet ? { feet: rule.feet } : {}), ...(rule.heading ? { heading: rule.heading } : {}) };
        // On another's turn it has the movement its Reaction gives, not what its own turn left it.
        const most = reaction ? movementAllowance(modeOf(token), actor.system?.speeds ?? {}).speed ?? 0 : left(token);
        // A random way is rolled as it goes, never beforehand.
        if (!(most > 0) || ((rule.move !== "random") && !await forcedWay(token, { ...way, most, game })))
            return false;
        if (reaction)
            await use(token, reaction);
        else
            for (const id of [...(rule.dash ? ["dash"] : []), "stand"]) {
                const action = commonAction(actor, id, { localize });
                if (action && usable(token, action))
                    await use(token, action);
            }
        if (!await go(token, way, reaction ? freeMovementFeet(actor) : Infinity))
            return false;
        if (rule.saves) {
            const giver = effect.flags?.wildpath?.conditionEffect?.sourceRef ?? null;
            const saved = [...(actor.effects ?? [])].filter(each => !each.disabled && [...(each.statuses ?? [])].includes(rule.saves)
                && ((each.flags?.wildpath?.conditionEffect?.sourceRef ?? null) === giver));
            if (saved.length)
                await repeatSaves(actor, token, saved.map(({ id }) => id));
        }
        return true;
    }
    /** Whether `token`'s creature can use `action` where it stands. */
    const usable = (token, action) => !actionUnavailableReason({ actor: token.actor, action: action, place: placeContext(token), localize, targetInRange: () => true });
    /** The attack `token`'s creature has for `target`, as a click on it would choose, and how near it must be. */
    function attackOn(token, target) {
        const actor = token.actor;
        const extraAttacks = actor.getExtraAttacks?.() ?? [];
        const distance = feetApart(token, target);
        const definitionOf = (action) => actionDefinitionFromAction(action, { actorSystem: actor.system });
        const candidate = (action) => {
            const { ok, definition } = definitionOf(action);
            if (!ok || !isPlainWeaponAttack(definition, extraAttacks))
                return [];
            const band = (distance === null) ? null : rangeBandForDistance(definition.range, distance);
            return [{ action, type: definition.attack?.type ?? "melee", band: band?.ok ? band.band : null }];
        };
        const unarmed = commonAction(actor, "unarmed", { localize });
        const can = (action) => usable(token, action);
        const chosen = chooseClickAttack({ attacks: [...actor.items].filter(item => (item.type === "action") && (item.system?.active !== false) && !weaponLostToForm(item, actor)).flatMap(candidate),
            fallback: (unarmed ? candidate(unarmed)[0] : null) ?? null, usable: can, walkable: can });
        if (!chosen)
            return null;
        const range = definitionOf(chosen.action).definition?.range;
        return { ...chosen, feet: Number(range?.normal?.value ?? range?.distance?.value ?? range?.reach?.value) || 5 };
    }
    /** One of `tokens`, by the dice policy when there are several; null when the die is closed unrolled. */
    async function oneOf(tokens) {
        if (tokens.length < 2)
            return tokens[0] ?? null;
        const rolled = await rollAmount({ type: "dice", number: 1, faces: tokens.length }, {}, localize("WILDPATH.FORCED.Target"), { game: game });
        return rolled ? tokens[Math.max(1, Math.min(rolled.total, tokens.length)) - 1] : null;
    }
    /**
     * Its one attack: on the nearest it can see, on one at random (of those it can attack where it stands, else of all it can
     * walk to) or on its anchor. Unless its rule moved it already, it first walks until the attack reaches.
     */
    async function attack(token, effect, rule, holds, all = Boolean(rule.multiattack)) {
        const seen = visibleCreatures(token, { hidden: false });
        const anchors = (rule.attack === "anchor") ? new Set(anchorsOf(token, effect, rule).map(({ id }) => id)) : null;
        const options = seen.filter(({ id }) => !anchors || anchors.has(id)).flatMap(target => {
            const chosen = attackOn(token, target);
            return (chosen && ((chosen.state === "ready") || (chosen.walkable && !rule.move))) ? [{ target, chosen }] : [];
        });
        const ready = options.filter(({ chosen }) => chosen.state === "ready");
        const nearest = (list) => {
            const feet = list.map(target => feetApart(token, target) ?? Infinity);
            return list.filter((_target, index) => feet[index] === Math.min(...feet));
        };
        const pool = (rule.attack === "nearest") ? nearest(seen).filter(target => options.some(option => option.target === target))
            : (ready.length ? ready : options).map(({ target }) => target);
        const target = await oneOf((rule.attack === "random") ? pool : nearest(pool));
        if (!target)
            return false;
        let chosen = attackOn(token, target);
        if (chosen?.state === "outOfRange") {
            await go(token, { move: "within", feet: chosen.feet, from: [target] });
            chosen = attackOn(token, target);
        }
        if (chosen?.state !== "ready")
            return false;
        const multiattack = all ? multiattackFor(token, chosen.action) : null;
        if (multiattack)
            await use(token, multiattack.action);
        const actor = token.actor;
        const sceneId = token.parent?.id ?? null;
        const declared = await coordinator.runActionIntent({ actorRef: actor.uuid, actionRef: chosen.action.uuid ?? `Item.${chosen.action.id}`,
            source: { tokenId: token.id, tokenRef: token.uuid ?? null, sceneId }, targetRefs: [{ actorRef: target.actor?.uuid ?? null, actorId: target.actor?.id ?? null, tokenId: target.id, sceneId }] });
        // The rest of its Multiattack, one at a time (a creature resolves one Action at a time), each on whoever is the one to attack by then.
        for (let more = (multiattack?.count ?? 1) - 1; (more > 0) && holds(); more--)
            if (!await attack(token, effect, rule, holds, false))
                break;
        return declared?.ok !== false;
    }
    /**
     * The Multiattack `token`'s creature can use that pays for `attack` (the first: a clay golem's third Slam needs its Hasten), and
     * how many of it that gives; null with none.
     */
    function multiattackFor(token, attack) {
        const pools = (attack.system?.definition?.costs?.anyOf ?? []).flat().map(({ capability }) => capability).filter(pool => ATTACK_POOL.test(pool));
        for (const action of token.actor.items) {
            const given = (action.type === "action") ? action.system?.definition?.restores?.find(({ resourceId }) => pools.includes(resourceId)) : null;
            if (given && usable(token, action))
                return { action, count: Number(given.amount) || 1 };
        }
        return null;
    }
    /**
     * As a creature's turn starts, after what else answers it: each `forced` compulsion on it, one after another, asked of the
     * GM first. A dead creature does nothing, and one Incapacitated only moves (a Harpy's song). Never awaited by the turn.
     */
    async function onTurnStart({ combatant }) {
        const token = (combatant?.token ?? null);
        const actor = token?.actor;
        if (!token?.parent || !actor || !game.user?.id || (game.users?.activeGM?.id !== game.user.id))
            return;
        for (const { effect, rules } of compelledBy(actor))
            for (const rule of rules.filter(({ forced, reaction }) => forced && !reaction)) {
                const holds = () => !deadCreature(actor) && (!incapacitated(actor) || (!rule.attack && (left(token) > 0))) && Boolean(ownTurnCombat(token, game))
                    && compelledBy(actor).some(each => each.effect === effect);
                if (!holds())
                    continue;
                const data = { effect: effect.name ?? "", name: token.name ?? actor.name ?? "" };
                // The turn may have passed, or the effect ended, while the GM was asked.
                if (!await ask({ ...data, move: rule.move ?? null, attack: rule.attack ?? null, ...(rule.dash ? { dash: true } : {}) }) || !holds())
                    continue;
                await tell(token, data);
                if (rule.move && !await move(token, effect, rule))
                    gmNotice("WILDPATH.NOTICE.ForcedNoMove", data, undefined, { logger });
                if (rule.attack && holds() && !await attack(token, effect, rule, holds)) {
                    gmNotice("WILDPATH.NOTICE.ForcedNoAttack", data, undefined, { logger });
                }
            }
    }
    /**
     * As an effect lands (createActiveEffect): what its `reaction` rules have its creature do at once, asked of the GM first. One
     * with no Reaction left, dead or Incapacitated stays.
     * shortcut: taking back the Action that gave the effect leaves the move; follow it (take-back) if a table asks.
     */
    async function onEffectCreated(effect, options = {}) {
        if (!game.user?.id || (game.users?.activeGM?.id !== game.user.id) || options.wildpath?.rollback || (options.wildpath?.applied === false))
            return;
        const actor = effect.parent;
        const rules = () => compelledBy(actor).find(each => each.effect.id === effect.id)?.rules.filter(({ forced, reaction }) => forced && reaction) ?? [];
        for (const rule of rules()) {
            const token = creatureToken(actor);
            if (!token?.parent)
                return;
            const action = reactionMove(localize("WILDPATH.FORCED.ReactionMove"));
            const holds = () => !deadCreature(actor) && !incapacitated(actor) && usable(token, action) && (rules().length > 0);
            const data = { effect: effect.name ?? "", name: token.name ?? actor.name ?? "" };
            if (!holds() || !await ask({ ...data, move: rule.move ?? null, attack: null, reaction: true }) || !holds())
                continue;
            await tell(token, data);
            if (!await move(token, effect, rule, action))
                gmNotice("WILDPATH.NOTICE.ForcedNoMove", data, undefined, { logger });
        }
    }
    return { onTurnStart, onEffectCreated };
}
/** Asks this GM whether a forced turn happens. */
async function askGM({ effect, name, move, attack, dash, reaction }) {
    const { game: { i18n }, foundry: { applications: { api: { DialogV2 } }, utils: { escapeHTML } } } = globalThis;
    const what = [dash && i18n.localize("WILDPATH.FORCED.Dash"), move && i18n.localize(`WILDPATH.FORCED.Move.${move}`), attack && i18n.localize(`WILDPATH.FORCED.Attack.${attack}`)].filter(Boolean);
    return await DialogV2.confirm({ classes: ["wildpath", "themed", "theme-light"], window: { title: i18n.localize("WILDPATH.FORCED.Title") },
        content: `<p>${escapeHTML(i18n.format(reaction ? "WILDPATH.FORCED.AskReaction" : "WILDPATH.FORCED.Ask", { effect, name }))}</p><ul>${what.map(line => `<li>${line}</li>`).join("")}</ul>`,
        yes: { label: i18n.localize("WILDPATH.FORCED.Yes") }, no: { label: i18n.localize("WILDPATH.FORCED.No") }, rejectClose: false }) === true;
}
