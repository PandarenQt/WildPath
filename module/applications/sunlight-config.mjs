/**
 * A "Sunlight" checkbox (`flags.wildpath.sunlight`) on the Scene, Ambient Light and Token config sheets: a sunlit
 * Scene (daytime outdoors), or a light that is sunlight (a Daylight spell, a sunbeam). See foundry-v14-sunlight.mts.
 */
const LIGHT_HINT = "WILDPATH.SUNLIGHT.LightHint";
const SHEETS = [
    { hook: "renderSceneConfig", tab: "environment", hint: "WILDPATH.SUNLIGHT.SceneHint" },
    { hook: "renderAmbientLightConfig", tab: "basic", hint: LIGHT_HINT },
    { hook: "renderTokenConfig", tab: "light", hint: LIGHT_HINT },
    { hook: "renderPrototypeTokenConfig", tab: "light", hint: LIGHT_HINT }
];
const localize = (key) => globalThis.game?.i18n?.localize(key) ?? key;
/** Add the checkbox to its tab, once per render; the sheet's own form submits it with the rest. */
function addSunlightField(app, element, { tab, hint }) {
    const panel = element.querySelector(`.tab[data-tab="${tab}"]`);
    if (!panel || panel.querySelector('[name="flags.wildpath.sunlight"]'))
        return;
    // A prototype Token's sheet edits `app.token`.
    const checked = (app.document ?? app.token)?.flags?.wildpath?.sunlight === true;
    panel.append(checkboxGroup("flags.wildpath.sunlight", checked, "WILDPATH.SUNLIGHT.Label", hint));
}
let checkboxes = 0;
/** A config sheet's form group of one checkbox `name`, its label and hint localized (also environment-config.mts). */
export function checkboxGroup(name, checked, label, hint) {
    const group = globalThis.document.createElement("div");
    group.className = "form-group";
    // Unique, as two sheets may be open at once: the label names its checkbox and clicking it toggles the box.
    const id = `wildpath-checkbox-${++checkboxes}`;
    group.innerHTML = `<label for="${id}">${localize(label)}</label>
    <div class="form-fields"><input type="checkbox" id="${id}" name="${name}"${checked ? " checked" : ""}></div>
    <p class="hint">${localize(hint)}</p>`;
    return group;
}
/** The same for one line of text (environment-config.mts). */
export function textGroup(name, value, label, hint) {
    const group = globalThis.document.createElement("div");
    group.className = "form-group";
    const id = `wildpath-text-${++checkboxes}`;
    group.innerHTML = `<label for="${id}">${localize(label)}</label>
    <div class="form-fields"><input type="text" id="${id}" name="${name}"></div>
    <p class="hint">${localize(hint)}</p>`;
    group.querySelector("input").setAttribute("value", value);
    return group;
}
export function registerSunlightConfig() {
    const hooks = globalThis.Hooks;
    for (const sheet of SHEETS)
        hooks?.on(sheet.hook, (app, element) => addSunlightField(app, element, sheet));
}
