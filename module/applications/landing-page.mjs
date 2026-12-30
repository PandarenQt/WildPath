import { ownConcentrationViews } from "../adapters/foundry-v14-concentration.mjs";
import { landingOf, landingPageContext, landingSceneChanges, withLink, LINK_TYPES } from "../helpers/landing-page.mjs";
import { partyMembers } from "./party-rest.mjs";
import { checkboxGroup } from "./sunlight-config.mjs";
const globals = globalThis;
const { ApplicationV2, HandlebarsApplicationMixin } = globals.foundry.applications.api;
const resolve = (uuid) => globals.fromUuidSync(uuid, { strict: false });
const uuidOf = (target) => target.closest("[data-uuid]")?.dataset.uuid ?? "";
/**
 * The landing page over the viewed Scene: its title, the party, and buttons to documents the GM drops on it. One element
 * drawn when something it shows changes; nothing is placed on the canvas, so it costs no frame time.
 */
export class WildPathLandingPage extends HandlebarsApplicationMixin(ApplicationV2) {
    static DEFAULT_OPTIONS = {
        id: "wildpath-landing",
        classes: ["wildpath", "landing-page", "themed", "theme-dark"],
        tag: "section",
        window: { frame: false, positioned: false },
        actions: { sheet: WildPathLandingPage.#onSheet, open: WildPathLandingPage.#onOpen, remove: WildPathLandingPage.#onRemove }
    };
    static PARTS = { landing: { template: "systems/wildpath/templates/hud/landing-page.hbs" } };
    async _prepareContext() {
        const { canvas, game, CONFIG } = globals;
        if (!canvas?.scene)
            return {};
        return landingPageContext({ scene: canvas.scene, party: partyMembers(game.actors), user: game.user,
            players: [...game.users].filter(user => !user.isGM), resolve, packVisible: pack => game.packs.get(pack)?.visible === true,
            icon: type => CONFIG[(type === "JournalEntryPage") ? "JournalEntry" : type]?.sidebarIcon ?? "fa-solid fa-link",
            conditions: Object.values(CONFIG.WILDPATH.CONDITIONS), concentrationsOf: actor => ownConcentrationViews(actor, game.i18n) });
    }
    async _onFirstRender(context, options) {
        await super._onFirstRender(context, options);
        if (!globals.game.user.isGM)
            return;
        this.element.addEventListener("dragover", event => event.preventDefault());
        this.element.addEventListener("drop", event => void this.#onDrop(event));
    }
    async #onDrop(event) {
        event.preventDefault();
        const uuid = globals.foundry.applications.ux.TextEditor.implementation.getDragEventData(event).uuid;
        const scene = globals.canvas?.scene;
        if (!uuid || !scene)
            return;
        if (!LINK_TYPES.includes(resolve(uuid)?.documentName ?? "")) {
            return void globals.ui.notifications.warn(globals.game.i18n.localize("WILDPATH.LANDING.CannotLink"));
        }
        await scene.setFlag("wildpath", "landing.links", withLink(landingOf(scene)?.links, uuid));
    }
    static async #onSheet(event, target) {
        await (await globals.fromUuid(uuidOf(target)))?.sheet?.render({ force: true });
    }
    static async #onOpen(event, target) {
        const document = await globals.fromUuid(uuidOf(target));
        if (!document)
            return;
        if (document.documentName === "Scene")
            await document.view?.();
        else if (document.documentName === "Macro")
            await document.execute?.();
        else if (document.documentName === "JournalEntryPage")
            await document.parent?.sheet?.render({ force: true, pageId: document.id });
        else
            await document.sheet?.render({ force: true });
    }
    static async #onRemove(event, target) {
        const scene = globals.canvas?.scene;
        const uuid = uuidOf(target);
        await scene?.setFlag("wildpath", "landing.links", (landingOf(scene)?.links ?? []).filter(link => link !== uuid));
    }
}
let page = null;
let pending = null;
let settled = Promise.resolve();
/** Show it on a landing page Scene until a Token is selected or a combat runs: then the action bar has its place. */
async function settle() {
    const { canvas, game } = globals;
    const shown = !!landingOf(canvas?.scene) && !canvas?.tokens?.controlled?.length && !game.combat?.started;
    if (shown)
        await (page ??= new WildPathLandingPage()).render({ force: true });
    // It has no closing transition, which Foundry would wait a second for.
    else if (page?.rendered)
        await page.close({ animate: false });
}
export function refreshLandingPage() {
    if (pending)
        clearTimeout(pending);
    // One at a time, each deciding when its turn comes: a hide during a render or a close would find nothing to hide.
    pending = setTimeout(() => {
        pending = null;
        settled = settled.then(settle).catch(error => console.error("Wild Path | The landing page could not be drawn", error));
    }, 50);
}
/** The landing page's fields on the Scene sheet's first tab; the sheet's own form submits them. */
function addLandingFields(app, element) {
    const panel = element.querySelector('.tab[data-tab="basics"]');
    if (!panel || panel.querySelector('[name^="flags.wildpath.landing."]'))
        return;
    const landing = app.document?.flags?.wildpath?.landing ?? {};
    const title = checkboxGroup("flags.wildpath.landing.title", false, "WILDPATH.LANDING.TitleLabel", "WILDPATH.LANDING.TitleHint");
    const input = title.querySelector("input");
    input.type = "text";
    input.value = landing.title ?? "";
    panel.append(checkboxGroup("flags.wildpath.landing.enabled", landing.enabled === true, "WILDPATH.LANDING.Label", "WILDPATH.LANDING.Hint"), title, checkboxGroup("flags.wildpath.landing.party", landing.party !== false, "WILDPATH.LANDING.Party", "WILDPATH.LANDING.PartyHint"));
}
/** Called once the game is ready. */
export function registerLandingPage() {
    const { Hooks } = globals;
    Hooks.on("renderSceneConfig", (app, element) => addLandingFields(app, element));
    Hooks.on("preUpdateScene", (scene, changes) => { Object.assign(changes, landingSceneChanges(scene, changes)); });
    for (const hook of ["canvasReady", "controlToken", "updateCombat", "deleteCombat", "updateScene", "deleteScene", "updateJournalEntry",
        "deleteJournalEntry", "createActor", "updateActor", "deleteActor"])
        Hooks.on(hook, () => refreshLandingPage());
    // A class gained, Hit Points changed by an effect, a condition.
    for (const kind of ["Item", "ActiveEffect"])
        for (const change of ["create", "update", "delete"]) {
            Hooks.on(`${change}${kind}`, document => { if (document.parent)
                refreshLandingPage(); });
        }
    refreshLandingPage();
}
