/**
 * What goes on after an Action, on the Builder (homebrew-content-builder.md): the Actions it uses once it completes
 * (`uses`), and those a custom effect gives its creature to use later (`grantedActions`). Pure.
 */
import { clone, rowsOf } from "./builder-rows.mjs";
/** The choice of a weapon attack made here, which a use names as `{{weapon}}`. */
const WEAPON = { id: "weapon", type: "select-one", label: "WILDPATH.BUILDER.Uses.Weapon", required: true, options: [], optionsFrom: { type: "weapons", each: "attack" }, effects: [{ type: "bindChoice" }] };
/** What a use's `action` says for that choice, before the choice is there. */
export const WEAPON_USE = "{{weapon}}";
const tokenOf = (action) => /^\{\{(.+)\}\}$/.exec(String(action ?? ""))?.[1] ?? null;
const bindingOf = (entry) => (((entry?.optionsFrom?.type === "weapons") && (entry.optionsFrom.each === "attack"))
    ? (entry.effects ?? []).find((effect) => effect?.type === "bindChoice") : null);
const usesToken = (uses, entry) => (uses ?? []).some(use => tokenOf(use?.action) === (bindingOf(entry)?.token ?? entry.id));
/** The weapon choices a use of the Action reads, which its row stands for. */
export const weaponChoices = (definition) => (definition.configuration ?? []).filter((entry) => bindingOf(entry) && usesToken(definition.uses, entry));
/** Whether a weapon choice is as this Builder makes one, but for its words. */
export const plainWeaponChoice = (entry) => {
    const { label: _label, ...rest } = entry;
    const { label: _made, ...plain } = WEAPON;
    return JSON.stringify(Object.entries(rest).sort()) === JSON.stringify(Object.entries(plain).sort());
};
/** The Actions it uses as rows. */
export const useRows = (definition) => (definition.uses ?? []).map(use => ({ action: String(use?.action ?? ""), target: String(use?.target ?? "same"), missed: use?.when === "missed", anyRange: use?.anyRange === true }));
/** The definition with `uses`, its weapon choice made when a use first names one and gone with the last that did, unless another part reads it. */
function withUses(definition, uses) {
    const { uses: before, configuration, ...next } = definition;
    const elsewhere = JSON.stringify(next);
    const choices = (configuration ?? []).filter(entry => !bindingOf(entry) || !usesToken(before, entry) || usesToken(uses, entry)
        || elsewhere.includes(`{{${bindingOf(entry).token ?? entry.id}}}`));
    if (uses.some(use => use.action === WEAPON_USE) && !choices.some(entry => bindingOf(entry) && usesToken([{ action: WEAPON_USE }], entry)))
        choices.push(clone(WEAPON));
    return { ...next, ...((configuration || choices.length) ? { configuration: choices } : {}), ...(uses.length ? { uses } : {}) };
}
/** The definition with the posted rows written over its uses: only what changed. */
export function writeUses(definition, submitted, differs) {
    const model = useRows(definition);
    const posted = rowsOf(submitted);
    return withUses(definition, (definition.uses ?? []).map((stored, index) => {
        const use = { ...stored };
        const changed = (field) => (posted[index]?.[field] !== undefined) && differs(posted[index][field], model[index][field]);
        if (changed("action"))
            use.action = String(posted[index].action);
        if (changed("target"))
            use.target = String(posted[index].target);
        if (changed("missed")) {
            if (posted[index].missed)
                use.when = "missed";
            else
                delete use.when;
        }
        if (changed("anyRange")) {
            if (posted[index].anyRange)
                use.anyRange = true;
            else
                delete use.anyRange;
        }
        return use;
    }));
}
/** One more use: an attack with a weapon picked as it is used. */
export const addUse = (definition) => withUses(definition, [...(definition.uses ?? []), { action: WEAPON_USE, target: "pick" }]);
export const removeUse = (definition, index) => withUses(definition, (definition.uses ?? []).filter((_use, at) => at !== index));
/** The definition whose custom effect in row `index` also gives `actions` (Item data) while it lasts. */
export function giveActions(definition, index, actions) {
    const next = clone(definition);
    const effect = next.effects?.[index];
    if ((effect?.type === "effect") && actions.length)
        effect.grantedActions = [...(effect.grantedActions ?? []), ...clone(actions)];
    return next;
}
/** Without Action `action` of those the effect in row `index` gives. */
export function takeAction(definition, index, action) {
    const next = clone(definition);
    const effect = next.effects?.[index];
    effect?.grantedActions?.splice(action, 1);
    if (effect?.grantedActions && !effect.grantedActions.length)
        delete effect.grantedActions;
    return next;
}
