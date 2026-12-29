import { chooseClickAttack, isPlainWeaponAttack } from "../helpers/click-attack.mjs";
import { actionUnavailableReason, knocksOut, oddsView, reasonLines } from "../helpers/action-bar-context.mjs";
import { actionDefinitionFromAction } from "../helpers/action-definitions.mjs";
import { commonAction } from "../helpers/common-actions.mjs";
import { eligibleTargetInRange, tokenDistance } from "../adapters/foundry-v14-auras.mjs";
import { deadCreature, ownTurnCombat } from "../adapters/foundry-v14-creature-tokens.mjs";
import { canBeSearched, searchCreature } from "./give-take.mjs";
import { lookingFrom } from "../adapters/foundry-v14-acting-origin.mjs";
import { placeContext, underwaterContext } from "../adapters/foundry-v14-senses.mjs";
import { tokensHostile } from "../adapters/foundry-v14-hostility.mjs";
import { rangeBandForDistance } from "../resolvers/action-pipeline-resolver.mjs";
import { cancelPicking, isPicking } from "./area-placement.mjs";
import { movementLeft } from "../adapters/foundry-v14-movement-adapter.mjs";
import { walkWithin } from "../adapters/foundry-v14-walk-path.mjs";
import { actionCover, foundryActionOdds } from "../resolvers/foundry-multiplayer-runtime.mjs";
import { noticeText } from "../helpers/gm-notice.mjs";
const globals = globalThis;
/** Beyond this distance between press and release it was a drag. */
const CLICK_SLOP_PX = 6;
/** A press this soon after an attack is the second half of a double click. */
const DOUBLE_CLICK_MS = 400;
const enabled = () => { try {
    return globals.game.settings?.get("wildpath", "clickToAttack") === true;
}
catch (_error) {
    return false;
} };
/** The Token a click acts for: the one Token its user has selected, on its own turn; else null. */
function actingToken() {
    const { canvas, game } = globals;
    const layer = canvas?.tokens;
    if (!enabled() || isPicking() || !canvas?.ready || !layer?.active || (game.activeTool !== "select") || (layer.controlled.length !== 1))
        return null;
    // Foundry's own click modes come first: measuring, a drag, a planned move, a Region being placed.
    if (canvas.controls?.ruler?.active || layer._draggedToken || layer._movementPlanningContext || canvas.regions?._placementContext)
        return null;
    const token = layer.controlled[0];
    return (token.isOwner && token.actor && ownTurnCombat(token.document)) ? token : null;
}
/** Whether `target` has Total Cover from this attack, made where `source` stands or from `point`. */
function covered(source, target, definition, point) {
    const document = source.document;
    const sourceToken = point ? { id: document.id, parent: document.parent, actor: source.actor, disposition: document.disposition,
        elevation: document.elevation, depth: document.depth, level: document.level,
        getOccupiedGridSpaceOffsets: () => document.getOccupiedGridSpaceOffsets?.({ ...document.toObject(true), ...point }) ?? [] } : document;
    return actionCover({ definition, sourceToken, targetToken: target.document }) === "total";
}
/**
 * The attack a plain click on `target` makes now, and the Token making it; null when that click is Foundry's. `covered`:
 * one it has in range is stopped by Total Cover alone, which counts as out of range (walk around it).
 */
export function clickAttackOn(target) {
    if (globals.game.user?.isGM || target.isOwner || !target.actor || !target.visible || deadCreature(target.actor))
        return null;
    const source = actingToken();
    if (!source || (source === target) || !tokensHostile(source.document, target.document))
        return null;
    const actor = source.actor;
    const distance = tokenDistance(source.document, target.document);
    const extraAttacks = actor.getExtraAttacks?.() ?? [];
    let hidden = false;
    const candidate = (action) => {
        const result = actionDefinitionFromAction(action, { actorSystem: actor.system });
        if (!result.ok || !isPlainWeaponAttack(result.definition, extraAttacks))
            return [];
        const band = (distance === null) ? null : rangeBandForDistance(result.definition.range, distance);
        let inBand = band?.ok ? band.band : null;
        // Underwater a weapon reaches no farther than its normal range.
        if ((inBand === "long") && underwaterContext(source.document, result.definition).weaponUnderwater)
            inBand = null;
        if (inBand && covered(source, target, result.definition)) {
            hidden = true;
            inBand = null;
        }
        return [{ action, type: result.definition.attack?.type ?? "melee", band: inBand }];
    };
    const attacks = [...actor.items].filter(item => (item.type === "action") && (item.system?.active !== false)).flatMap(candidate);
    const reason = (action, targetInRange) => actionUnavailableReason({ actor: actor, action, place,
        localize: key => globals.game.i18n.localize(key), targetInRange });
    const unarmed = commonAction(actor, "unarmed", { localize: key => globals.game.i18n.localize(key) });
    const place = placeContext(source.document);
    const chosen = chooseClickAttack({ attacks, fallback: (unarmed ? candidate(unarmed)[0] : null) ?? null,
        usable: action => !reason(action, definition => eligibleTargetInRange(definition, source.document)),
        walkable: action => !reason(action, () => true) });
    return chosen ? { ...chosen, source, covered: hidden && (chosen.state === "outOfRange") } : null;
}
/* -------------------------------------------- */
/*  The way to an enemy out of range            */
/* -------------------------------------------- */
const WALK_LAYER = "wildpath-walk";
let walk = null;
function forgetWalk() {
    if (walk)
        globals.canvas?.interface?.grid.destroyHighlightLayer(WALK_LAYER);
    walk = null;
}
const walkTo = (target) => ((walk?.target === target) ? walk : null);
/** Work out the way that brings `target` in the attack's normal range, and draw it; false without one. */
async function planWalk(attack, target) {
    forgetWalk();
    const actor = attack.source.actor;
    const { definition } = actionDefinitionFromAction(attack.action, { actorSystem: actor.system });
    const range = definition?.range;
    const feet = Number(range?.normal?.value ?? range?.distance?.value ?? range?.reach?.value);
    const source = attack.source;
    const left = movementLeft({ actor, movementMode: source.document.movementAction ?? "walk", grid: source.document.parent?.grid });
    const way = Number.isFinite(feet) ? walkWithin({ token: source, target: target, feet, most: left,
        clear: point => !covered(attack.source, target, definition, point) }) : null;
    if (!way)
        return false;
    const { movementWarnings } = await import("./token-ruler.mjs");
    if (globals.canvas?.tokens?.hover !== target)
        return true;
    const base = source.document.toObject(true);
    walk = { source, target, ...way,
        warnings: movementWarnings(source, way.points.map(point => ({ ...base, ...point }))) };
    const { grid } = globals.canvas.interface;
    grid.addHighlightLayer(WALK_LAYER);
    for (const point of way.points.slice(1))
        for (const offset of source.document.getOccupiedGridSpaceOffsets?.(point) ?? []) {
            grid.highlightPosition(WALK_LAYER, { ...source.document.parent.grid.getTopLeftPoint(offset), color: 0xe0b44c, border: 0xe0b44c, alpha: 0.35 });
        }
    return true;
}
/** Walk the way shown, as any drag would (Opportunity Attacks, areas, terrain); true once it stands at its end. */
async function walkWay({ source, points }) {
    const action = source.document.movementAction;
    const end = points.at(-1);
    await source.document.move(points.slice(1).map(point => ({ ...point, ...(action ? { action } : {}) })), { method: "dragging" });
    await source.movementAnimationPromise;
    // Foundry stores whole pixels; a hex's own corner is none.
    return (source.document._source.x === Math.round(end.x)) && (source.document._source.y === Math.round(end.y));
}
let attacking = false;
let attackedAt = -Infinity;
/** Make the attack a click on `target` makes. One at a time: a double click attacks once. */
export async function clickAttack(target) {
    let attack = attacking ? null : clickAttackOn(target);
    if (!attack)
        return;
    const { game, ui, CONFIG } = globals;
    const way = walkTo(target);
    if ((attack.state === "outOfRange") && !way) {
        attackedAt = Date.now();
        if (!attack.walkable)
            return void ui.notifications.warn(game.i18n.localize(attack.covered ? "WILDPATH.COVER.TotalRefused" : "WILDPATH.REFUSAL.OutOfRange"));
        if (!await planWalk(attack, target))
            return void ui.notifications.warn(noticeText(game.i18n.format("WILDPATH.CLICKATTACK.NoWay", { name: target.document.name ?? "" })));
        return showCard(target);
    }
    attacking = true;
    hideCard();
    try {
        if (attack.state === "outOfRange") {
            // Judged again where it stopped: something may have stopped it, or its target may be gone.
            const there = await walkWay(way);
            const next = there ? clickAttackOn(target) : null;
            if (next?.state !== "ready")
                return void ui.notifications.warn(game.i18n.localize("WILDPATH.CLICKATTACK.Stopped"));
            attack = next;
        }
        target.setTarget(true, { releaseOthers: true });
        // The Unarmed Strike is no Item: Item#use runs on the Action this creature has for it. An unusable one says why.
        const options = knocksOut(attack.source.actor.uuid) ? { knockOut: true } : {};
        await (attack.action.use ? attack.action.use(options) : CONFIG.Item.documentClass.prototype.use.call(attack.action, options));
    }
    finally {
        attacking = false;
        attackedAt = Date.now();
        refreshCard();
    }
}
/* -------------------------------------------- */
/*  The hover card                              */
/* -------------------------------------------- */
let card = null;
let shown = null;
function hideCard() {
    shown = null;
    forgetWalk();
    if (card)
        card.hidden = true;
    delete document.body.dataset.wildpathCursor;
}
/** The card over `target`: the attack, out of range or not, and its odds where this user may see them. */
function showCard(target) {
    const attack = attacking ? null : clickAttackOn(target);
    if (!attack)
        return hideCard();
    const { canvas, game } = globals;
    const line = (className, text) => {
        const element = document.createElement("div");
        element.className = className;
        element.textContent = text;
        return element;
    };
    if (!card) {
        card = document.createElement("div");
        card.id = "wildpath-click-attack";
        document.body.append(card);
    }
    const lines = [line("attack-name", attack.action.name ?? "")];
    const way = (attack.state === "outOfRange") ? walkTo(target) : null;
    if (!way)
        forgetWalk();
    if (way)
        lines.push(line("attack-chance", game.i18n.format("WILDPATH.CLICKATTACK.Walk", { distance: String(Math.round(way.cost)), units: canvas.grid.units })), ...way.warnings.map(text => line("attack-refused", text)), line("attack-detail", game.i18n.localize("WILDPATH.CLICKATTACK.Again")));
    else if (attack.state === "outOfRange")
        lines.push(line("attack-refused", game.i18n.localize(attack.covered ? "WILDPATH.CONDITIONS.CoverTotal" : "WILDPATH.CLICKATTACK.OutOfRange")), ...(attack.walkable ? [line("attack-detail", game.i18n.localize("WILDPATH.CLICKATTACK.ShowWay"))] : []));
    else if (attack.state === "unavailable")
        lines.push(line("attack-refused", game.i18n.localize("WILDPATH.ACTIONBAR.Unavailable")));
    else {
        const odds = foundryActionOdds({ actor: attack.source.actor, action: attack.action,
            sourceToken: attack.source.document, targetTokens: [target.document], user: game.user });
        const view = oddsView(odds);
        const data = view?.lines[0]?.data;
        if (view && data) {
            const mode = view.lines[0].mode;
            lines.push(line("attack-chance", game.i18n.format("WILDPATH.CLICKATTACK.Chance", { chance: view.badge })), line("attack-detail", game.i18n.format("WILDPATH.CLICKATTACK.Versus", { ...data, mode: mode ? game.i18n.localize(mode) : "" })), ...reasonLines(odds[0]?.reasons, game.i18n).map(text => line("attack-detail", text)));
        }
    }
    card.replaceChildren(...lines);
    card.hidden = false;
    shown = target;
    document.body.dataset.wildpathCursor = ((attack.state === "ready") || way) ? "attack" : "refused";
    // Above the Token, or below its top edge when there is no room, and inside the window.
    const at = canvas.clientCoordinatesFromCanvas({ x: target.center.x, y: target.bounds.top });
    const { width, height } = card.getBoundingClientRect();
    card.style.left = `${Math.max(4, Math.min(at.x - (width / 2), window.innerWidth - width - 4))}px`;
    card.style.top = `${Math.max(4, at.y - height - 8)}px`;
}
/** What the card says may have changed (a move, a turn, a spent Action): work it out again for the hovered Token. */
function refreshCard() {
    const hovered = globals.canvas?.tokens?.hover ?? null;
    if (hovered && !hovered.destroyed)
        showCard(hovered);
    else if (shown)
        hideCard();
}
/* -------------------------------------------- */
/** Whether a press is a plain left click: a key held is Foundry's (Shift adds to a selection). */
const plain = (event) => (event?.type === "pointerdown") && ((event.button ?? 0) === 0)
    && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey;
/** Whether a double click on `token` searches it: it can be, and this player may not open its sheet. */
const searchedOnly = (token) => !globals.game.user?.isGM && !token.document.hidden && canBeSearched(token.document.actor)
    && !token.document.actor.testUserPermission(globals.game.user, "LIMITED");
/** Let a player's click on an enemy's Token attack it (at init: Tokens drawn later use this class). */
export function registerClickAttack(config) {
    const Base = config.Token?.objectClass;
    if (!config.Token || !Base)
        return;
    class WildPathClickToken extends Base {
        /** Where the press that may attack began. */
        #press = null;
        /** @inheritDoc So is one an Action is being aimed from, sight of its own or not. */
        _isVisionSource() {
            if (super._isVisionSource())
                return true;
            const { canvas } = globals;
            const token = this;
            return !!lookingFrom(token.document) && !!canvas?.visibility?.tokenVision && (token.document.level === canvas.level?.id);
        }
        /** @inheritDoc A player may not control an enemy's Token, so Foundry would drop the press before `_onClickLeft`. */
        _canControl(user, event) {
            return super._canControl(user, event) || (plain(event) && !!clickAttackOn(this));
        }
        /** @inheritDoc A dead creature, or one the GM opened, is searched by a player who may not open its sheet. */
        _canView(user, event) {
            return super._canView(user, event) || (plain(event) && (globals.game.activeTool === "select") && searchedOnly(this));
        }
        /** @inheritDoc */
        _onClickLeft2(event) {
            if (!searchedOnly(this))
                return super._onClickLeft2(event);
            event.stopPropagation();
            const { actor, name } = this.document;
            void searchCreature(actor, undefined, name);
        }
        /** @inheritDoc The attack waits for the release, so a drag or a long press (a ping) is none. */
        _onClickLeft(event) {
            this.#press = null;
            if (!plain(event) || !clickAttackOn(this))
                return super._onClickLeft(event);
            event.stopPropagation();
            if ((Date.now() - attackedAt) > DOUBLE_CLICK_MS)
                this.#press = { x: event.clientX, y: event.clientY };
        }
        /** @inheritDoc */
        _onUnclickLeft(event) {
            const press = this.#press;
            this.#press = null;
            if (!press)
                return super._onUnclickLeft(event);
            event.stopPropagation();
            if (Math.hypot(event.clientX - press.x, event.clientY - press.y) <= CLICK_SLOP_PX)
                void clickAttack(this);
        }
        /** @inheritDoc */
        _onLongPress(event, origin) {
            this.#press = null;
            return super._onLongPress(event, origin);
        }
        /** @inheritDoc */
        _onHoverIn(event, options) {
            const result = super._onHoverIn(event, options);
            showCard(this);
            return result;
        }
        /** @inheritDoc */
        _onHoverOut(event, options) {
            if (shown === this)
                hideCard();
            return super._onHoverOut(event, options);
        }
    }
    config.Token.objectClass = WildPathClickToken;
    for (const hook of ["controlToken", "updateToken", "deleteToken", "updateActor", "updateCombat", "deleteCombat"]) {
        globals.Hooks.on(hook, () => { forgetWalk(); if (shown || globals.canvas?.tokens?.hover)
            refreshCard(); });
    }
    // A creature that dies is no longer aimed at, so the next Action asks for its target; one targeted when dead (Revivify) stays.
    globals.Hooks.on("applyTokenStatusEffect", (token, statusId, active) => {
        const target = token;
        if (active && (statusId === "dead") && target.targeted?.has(globals.game.user))
            target.setTarget(false, { releaseOthers: false });
    });
    // Another Scene has none of the creatures being aimed at.
    globals.Hooks.on("canvasTearDown", cancelPicking);
    // The card stands on the screen, not on the canvas: a pan or zoom leaves it behind.
    for (const hook of ["canvasPan", "canvasTearDown"])
        globals.Hooks.on(hook, () => { if (shown)
            hideCard(); });
}
