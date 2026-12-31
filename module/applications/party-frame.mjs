import { concentrationsOf, isSustained } from "../adapters/foundry-v14-concentration.mjs";
import { noticeText } from "../helpers/gm-notice.mjs";
import { partyFrameContext, partyName, partyRoster } from "../helpers/party-frame-context.mjs";
import { partyMembers } from "../helpers/related-creatures.mjs";
import { isPicking, pickAt } from "./area-placement.mjs";
import { effectSourceName } from "../helpers/effect-views.mjs";
import { conditionTip } from "../helpers/tooltips.mjs";
import { followKeyboardFocus, goToToken, showTooltipOnFocus } from "./hud-focus.mjs";
import { describeTooltips } from "./tooltips.mjs";
const globals = globalThis;
const { ApplicationV2, HandlebarsApplicationMixin } = globals.foundry.applications.api;
/** Its entry among the folded parts of the HUD, which this browser remembers with the action bar's. */
const FOLDED = "party";
const foldedParts = () => (globals.game.settings.get("wildpath", "foldedBarGroups") ?? []);
/** A click this soon after one that aimed is the second half of a double click. */
const DOUBLE_CLICK_MS = 400;
/** The creatures shown, found once: what changes who they are clears it (registerPartyFrame). */
let roster = null;
/** The party's characters, and below each the creatures on the viewed Scene it controls that this user owns. */
function currentRoster() {
    if (roster)
        return roster;
    const own = [...new Set((globals.canvas?.tokens?.placeables ?? []).map(token => token.actor))].filter(actor => actor?.isOwner);
    return roster = partyRoster(partyMembers(globals.game.actors), member => own.filter(creature => creature.system?.companion?.controllers?.includes(member.uuid)));
}
/**
 * The party frame: the party's creatures in a column under Foundry's Scene navigation, so it moves with Foundry's own controls and
 * never lies over them. A click goes to a creature's Token, or, while an Action is aimed, aims at it as a click on the Token
 * does; a double click opens its sheet for a user who may read it.
 */
export class WildPathPartyFrame extends HandlebarsApplicationMixin(ApplicationV2) {
    static DEFAULT_OPTIONS = {
        id: "wildpath-party-frame",
        classes: ["wildpath", "party-frame", "themed", "theme-dark"],
        tag: "aside",
        window: { frame: false, positioned: false },
        actions: { fold: WildPathPartyFrame.#onFold, member: WildPathPartyFrame.#onMember }
    };
    static PARTS = { party: { template: "systems/wildpath/templates/hud/party-frame.hbs", scrollable: [".party-members"] } };
    async _prepareContext() {
        const { game, CONFIG } = globals;
        this.#members = partyFrameContext({ roster: currentRoster(), user: game.user,
            conditions: Object.values(CONFIG.WILDPATH.CONDITIONS), concentrationsOf: concentrationsOf() });
        return { folded: foldedParts().includes(FOLDED), members: this.#members };
    }
    /** The creatures as last drawn, for their tooltips. */
    #members = [];
    /** A creature with what it concentrates on and its conditions, or one of its conditions alone. */
    #describe(element, full) {
        const { i18n, user } = globals.game;
        const actor = this.#actorOf(element);
        const member = this.#members.find(({ uuid }) => uuid === actor?.uuid);
        if (!member)
            return null;
        const conditions = member.conditions.filter(({ id }) => (element.dataset.conditionId ?? id) === id)
            .map(condition => ({ ...condition, source: effectSourceName(actor, condition.id, user) }));
        if (element.dataset.tip === "condition")
            return conditionTip({ conditions, full, i18n });
        return conditionTip({ name: member.name, conditions, full, i18n,
            notes: member.concentrations.map(({ name }) => ({ text: i18n.format("WILDPATH.AREA.Concentrating", { area: name }), said: true })) });
    }
    /** @inheritDoc */
    async _insertElement(element, options) {
        const column = document.getElementById("ui-left-column-2");
        if (!column || document.getElementById(element.id))
            return super._insertElement(element, options);
        column.append(element);
    }
    #sizes = null;
    /** @inheritDoc */
    async _onFirstRender(context, options) {
        await super._onFirstRender(context, options);
        const { element } = this;
        element.setAttribute("aria-label", globals.game.i18n.localize("WILDPATH.PARTY.Label"));
        followKeyboardFocus(element);
        describeTooltips(element, (target, full) => this.#describe(target, full));
        showTooltipOnFocus(element);
        element.addEventListener("dblclick", event => {
            const actor = this.#actorOf(event.target);
            if (actor && !this.#aimedJustNow() && actor.testUserPermission(globals.game.user, "LIMITED"))
                void actor.sheet?.render({ force: true });
        });
        // Where it ends, for the turn order to keep clear of (wildpath.css). Foundry's tools beside it take more columns on a low screen.
        this.#sizes = new ResizeObserver(() => document.body.style.setProperty("--wp-party-right", `${element.getBoundingClientRect().right}px`));
        for (const sized of [element, document.getElementById("ui-left-column-1")])
            if (sized)
                this.#sizes.observe(sized);
    }
    /** @inheritDoc */
    _onClose(options) {
        super._onClose(options);
        this.#sizes?.disconnect();
        document.body.style.removeProperty("--wp-party-right");
    }
    #actorOf(target) {
        const uuid = target.closest("[data-uuid]")?.dataset.uuid;
        return (currentRoster().find(({ actor }) => actor.uuid === uuid)?.actor ?? null);
    }
    #aimed = -Infinity;
    #aimedJustNow() { return (Date.now() - this.#aimed) < DOUBLE_CLICK_MS; }
    static async #onMember(_event, target) {
        const actor = this.#actorOf(target);
        if (!actor || (!isPicking() && this.#aimedJustNow()))
            return;
        const token = actor.getActiveTokens?.().find(({ visible }) => visible);
        if (isPicking())
            this.#aimed = Date.now();
        if (token && isPicking())
            pickAt(token);
        else if (!(await goToToken(token))) {
            globals.ui.notifications.warn(noticeText(globals.game.i18n.format("WILDPATH.PARTY.NotInSight", { name: partyName(actor) })));
        }
    }
    static async #onFold() {
        const folded = foldedParts();
        await globals.game.settings.set("wildpath", "foldedBarGroups", folded.includes(FOLDED) ? folded.filter(id => id !== FOLDED) : [...folded, FOLDED]);
        await this.render();
    }
}
let frame = null;
let pending = null;
/** Show the frame while this user wants it and there is a party, and draw it anew after a change. */
export function refreshPartyFrame() {
    if (pending)
        clearTimeout(pending);
    pending = setTimeout(() => {
        pending = null;
        if ((globals.game.settings.get("wildpath", "partyFrame") === true) && currentRoster().length)
            void (frame ??= new WildPathPartyFrame()).render({ force: true });
        // Also while it is being drawn, when it is not `rendered`: Foundry closes it once that is done, and one not open is left alone.
        else
            void frame?.close({ animate: false });
    }, 50);
}
/** Register the hooks that keep the frame on the party (called once the game is ready). Only its own creatures' changes draw it, and what they may concentrate on elsewhere. */
export function registerPartyFrame() {
    const { Hooks } = globals;
    const anew = () => { roster = null; refreshPartyFrame(); };
    // Who is in it: a character made, given to a player or taken from one, a creature put on or off the viewed Scene.
    for (const hook of ["createActor", "deleteActor", "canvasReady", "createUser", "deleteUser"])
        Hooks.on(hook, anew);
    Hooks.on("updateUser", (_user, changes) => { if ("role" in changes)
        anew(); });
    for (const hook of ["createToken", "deleteToken"])
        Hooks.on(hook, (token) => { if (token.parent === globals.canvas?.scene)
            anew(); });
    Hooks.on("updateToken", (token, changes) => {
        if ((token.parent === globals.canvas?.scene) && ["name", "actorId", "actorLink", "hidden"].some(key => key in changes))
            anew();
    });
    // A document's creature: itself, or the one its Item or an effect on that is of.
    const shows = (document) => {
        const uuids = new Set((roster ?? []).map(({ actor }) => actor.uuid));
        return [document, document?.parent, document?.parent?.parent].some(owner => uuids.has(owner?.uuid));
    };
    Hooks.on("updateActor", (actor, changes) => {
        if (("ownership" in changes) || ("sort" in changes) || changes.system?.companion)
            anew();
        else if (shows(actor))
            refreshPartyFrame();
    });
    for (const kind of ["Item", "ActiveEffect"])
        for (const change of ["create", "update", "delete"]) {
            Hooks.on(`${change}${kind}`, (document) => { if (shows(document) || isSustained(document))
                refreshPartyFrame(); });
        }
    refreshPartyFrame();
}
