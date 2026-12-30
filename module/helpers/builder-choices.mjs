/**
 * The choices an Action asks its user as it is used, as the Homebrew Builder's rows (action-builder.mts): the creatures a
 * transformation or a summon picks from, and options that each change what the Action does.
 */
import { clone, loose, nextRowId, number, rowsOf } from "./builder-rows.mjs";
const choicesOf = (definition) => (Array.isArray(definition.configuration) ? definition.configuration : []);
export const isPickOne = (entry) => ["option", "select-one"].includes(entry?.type);
const optionValue = (option) => String(option?.value ?? option?.id ?? "");
/** The choice a part (`transform`, `summon`) reads its creature from, or null. */
export const creatureChoice = (definition, part) => (part?.choiceId ? choicesOf(definition).find(entry => entry?.id === part.choiceId) ?? null : null);
/**
 * The creatures (UUIDs) a part names: its one (`ref`: "formRef", "actorRef"), or those its choice offers; null when a die,
 * or a search of the creatures there are, decides which.
 */
export function creaturesOf(definition, part, ref) {
    if (!part?.choiceId)
        return part?.[ref] ? [String(part[ref])] : [];
    const entry = creatureChoice(definition, part);
    if (!isPickOne(entry) || !Array.isArray(entry.options) || entry.optionsFrom || (definition.draw?.choiceId === entry.id))
        return null;
    return [...new Set(entry.options.map(optionValue))];
}
/** The definition's choices without a part's own, which nothing else reads. */
export function dropCreatureChoice(next, part) {
    if (!part?.choiceId)
        return;
    next.configuration = choicesOf(next).filter(entry => entry?.id !== part.choiceId);
    if (next.draw?.choiceId === part.choiceId)
        next.draw = null;
}
/**
 * `part` naming the creatures `uuids`: one by itself, more as a choice its user makes. A choice there already stays one, and
 * each creature it keeps stays as it was, with its label and whatever picking it changes.
 */
export function withCreatures(next, part, ref, uuids, { id, label, nameOf }) {
    const { [ref]: _one, choiceId, ...rest } = part;
    const entry = creatureChoice(next, part);
    if (!uuids.length)
        dropCreatureChoice(next, part);
    if (!uuids.length || (!entry && (uuids.length < 2)))
        return { ...rest, ...(uuids.length ? { [ref]: uuids[0] } : {}) };
    const stored = new Map((entry?.options ?? []).map((option) => [optionValue(option), option]));
    const options = uuids.map(uuid => stored.get(uuid) ?? { id: uuid, label: nameOf?.(uuid) ?? uuid });
    const taken = choicesOf(next).some(each => each?.id === id);
    const made = { ...(entry ? clone(entry) : { id: taken ? nextRowId(choicesOf(next), id) : id, type: "select-one", label, required: true }), options };
    next.configuration = entry ? choicesOf(next).map(each => (each === entry ? made : each)) : [...choicesOf(next), made];
    return { ...rest, choiceId: made.id };
}
/* -------------------------------------------- */
/*  Options that change the Action              */
/* -------------------------------------------- */
/** A choice the Builder made: never read as "apply one of these effects", whatever it comes to look like. */
export const isPickId = (id) => /^choice-\d+$/.test(String(id ?? ""));
const only = (value, keys) => Object.keys(value).every(key => (value[key] == null) || keys.includes(key));
const isKeep = (effect) => ["keepEffect", "keep-effect"].includes(effect?.type);
/** What picking an option can do, by its field: the engine's effect type (and its alias), and whether it is as the row shows it. */
const OPTION_EFFECTS = {
    cost: { types: ["add-cost", "addCost"], known: ({ cost }) => only(cost ?? {}, ["allOf"]) && (cost?.allOf?.length === 1) && only(cost.allOf[0], ["capability", "amount"]) },
    restore: { types: ["restore"], known: effect => only(effect, ["type", "resourceId", "amount"]) },
    damageType: { types: ["replaceDamageType", "replace-damage-type"], known: (effect, damage) => only(effect, ["type", "componentIds", "damageType"]) && Boolean(effect.damageType)
            && (!effect.componentIds || damage.every(id => effect.componentIds.includes(id))) }
};
const effectOf = (option, field) => (option.effects ?? []).find((effect) => OPTION_EFFECTS[field].types.includes(effect?.type)) ?? null;
const idsOf = (list) => (Array.isArray(list) ? list.map((entry) => String(entry?.id ?? "")) : []);
/** Whether a choice is one the rows show whole: options with a name, each applying parts of the Action, costing, refilling or changing the damage type. */
function isPick(definition, entry) {
    const damage = idsOf(definition.damage);
    // What another part reads this choice for (an enchantment, a kind of stat block, a die) is told there.
    const read = Object.values(definition).some(part => Object.entries(part ?? {}).some(([key, value]) => /choiceId$/i.test(key) && (value === entry?.id)));
    return (isPickOne(entry) || (entry?.type === "select-many")) && !read && !entry.fromCast && Array.isArray(entry.options) && (entry.options.length > 0)
        && only(entry, ["id", "type", "label", "required", "options", "effects", "defaultValue", "max"]) && ((entry.max == null) || Number.isInteger(entry.max))
        && (entry.effects ?? []).every((effect, index) => !index && isKeep(effect) && only(effect, ["type", "effectIds", "keep"]) && Array.isArray(effect.effectIds))
        && entry.options.every((option) => only(option, ["id", "label", "value", "effects"]) && (option.effects ?? []).every((effect, index) => {
            const kind = Object.values(OPTION_EFFECTS).find(({ types }) => types.includes(effect?.type));
            return Boolean(kind?.known(effect, damage)) && (option.effects.findIndex((other) => kind.types.includes(other?.type)) === index);
        }));
}
/** The choices with rows: those `isPick` knows but the ones another section edits (`claimed`). */
export const picksOf = (definition, claimed) => choicesOf(definition).filter(entry => !claimed.includes(entry) && isPick(definition, entry));
/** The parts of the Action an option applies: those its `keep` lists, or the one its value names. */
function partsOf(entry, option) {
    const effect = (entry.effects ?? []).find(isKeep);
    if (!effect)
        return [];
    const value = optionValue(option);
    return [effect.keep?.[value] ?? value].flat().map(String).filter(id => effect.effectIds.includes(id));
}
/** Choices as rows. `localize` says a stored language key in words. */
export const pickRows = (entries, localize = text => text) => entries.map(entry => ({ id: String(entry.id ?? ""), label: localize(String(entry.label ?? "")),
    required: entry.required === true, many: entry.type === "select-many", max: entry.max ?? null, preset: String(entry.defaultValue ?? ""),
    options: entry.options.map(option => {
        const [cost, restore] = [effectOf(option, "cost")?.cost.allOf[0], effectOf(option, "restore")];
        return { value: optionValue(option), label: localize(String(option.label ?? "")), parts: partsOf(entry, option), pool: String(cost?.capability ?? ""), amount: cost ? (cost.amount ?? 1) : null,
            restores: String(restore?.resourceId ?? ""), restored: restore ? (restore.amount ?? 1) : null, damageType: String(effectOf(option, "damageType")?.damageType ?? "") };
    }) }));
/** `entry` with a posted row written over it: only what changed. */
export function writePick(entry, row, model, differs) {
    const next = clone(entry);
    const changed = (from, to, field) => (from[field] !== undefined) && differs(from[field], to?.[field]);
    if (changed(row, model, "label"))
        next.label = String(row.label ?? "").trim();
    if (changed(row, model, "required"))
        next.required = Boolean(row.required);
    if (changed(row, model, "many")) {
        next.type = row.many ? "select-many" : "select-one";
        if (!row.many)
            delete next.max;
    }
    if (changed(row, model, "max") && (next.type === "select-many")) {
        const max = Math.trunc(number(row.max) ?? 0);
        if (max >= 1)
            next.max = max;
        else
            delete next.max;
    }
    const posted = rowsOf(row.options);
    // By its place first: two options written by hand may share a value.
    const postedOf = (value, index) => [posted[index], ...posted].find(each => each && (String(each.value) === value));
    next.options = next.options.map((option, index) => {
        const from = postedOf(optionValue(option), index);
        const to = model.options[index];
        if (!from)
            return option;
        const made = { ...option };
        if (changed(from, to, "label"))
            made.label = String(from.label ?? "").trim();
        const value = (field) => (from[field] !== undefined ? from[field] : to[field]);
        const put = (field, fresh, content) => {
            const old = effectOf(made, field);
            const effects = (made.effects ?? []).flatMap((effect) => ((effect !== old) ? [effect] : content ? [{ ...effect, ...content }] : []));
            if (!old && content)
                effects.push({ ...fresh, ...content });
            if (effects.length)
                made.effects = effects;
            else
                delete made.effects;
        };
        const amount = (field) => Math.max(1, Math.trunc(number(value(field)) ?? 1));
        if (changed(from, to, "pool") || changed(from, to, "amount")) {
            const capability = String(value("pool") ?? "").trim();
            put("cost", { type: "add-cost" }, capability ? { cost: { allOf: [{ capability, amount: amount("amount") }] } } : null);
        }
        if (changed(from, to, "restores") || changed(from, to, "restored")) {
            const resourceId = String(value("restores") ?? "").trim();
            put("restore", { type: "restore" }, resourceId ? { resourceId, amount: amount("restored") } : null);
        }
        if (changed(from, to, "damageType")) {
            const damageType = String(from.damageType ?? "").trim().toLowerCase();
            // With no ids it is all the damage there is, a row added later too.
            put("damageType", { type: "replaceDamageType" }, damageType ? { damageType } : null);
        }
        return made;
    });
    const parts = model.options.map((option, index) => {
        const from = postedOf(option.value, index);
        return (from && changed(from, option, "parts")) ? rowsOf(from.parts).map(String) : option.parts;
    });
    if (parts.some((ids, index) => ids !== model.options[index].parts))
        setParts(next, model, parts);
    if (changed(row, model, "preset")) {
        const option = next.options.find((each) => optionValue(each) === String(row.preset));
        if (option)
            next.defaultValue = option.value ?? option.id;
        else
            delete next.defaultValue;
    }
    return next;
}
/** Each option's parts written whole: a part any option lists applies only with that option; one no option listed before, and none does now, still never applies. */
function setParts(entry, model, parts) {
    const stored = (entry.effects ?? []).find(isKeep) ?? null;
    const before = model.options.flatMap(option => option.parts);
    const effectIds = [...new Set([...(stored?.effectIds ?? []).filter((id) => !before.includes(id)), ...parts.flat()])];
    entry.effects = effectIds.length ? [{ ...(stored ?? { type: "keepEffect" }), effectIds, keep: Object.fromEntries(entry.options.map((option, index) => [optionValue(option), parts[index]])) }] : [];
}
/** A choice of two options, which its user makes. */
export function newPick(configuration) {
    const option = (index) => ({ id: `option-${index}`, value: `option-${index}`, label: String(index) });
    const used = configuration.filter(entry => isPickId(entry?.id));
    return { id: nextRowId(used, "choice"), type: "select-one", label: "WILDPATH.BUILDER.Picks.New", required: true, options: [option(1), option(2)] };
}
/** `entry` with one more option. */
export function withOption(entry) {
    const id = nextRowId(entry.options, "option");
    return { ...entry, options: [...entry.options, { id, value: id, label: String(entry.options.length + 1) }] };
}
/** `entry` without its option at `index`; null when none is left. */
export function withoutOption(entry, index) {
    const next = clone(entry);
    const [removed] = next.options.splice(index, 1);
    if (!removed || !next.options.length)
        return null;
    if (loose(next.defaultValue) === loose(removed.value ?? removed.id))
        delete next.defaultValue;
    const effect = (next.effects ?? []).find(isKeep);
    if (!effect)
        return next;
    const own = partsOf(entry, removed);
    if (effect.keep)
        delete effect.keep[optionValue(removed)];
    // What only it applied applies whatever is picked, as a part no option lists does.
    const left = next.options.flatMap((option) => partsOf(next, option));
    effect.effectIds = effect.effectIds.filter((id) => !own.includes(id) || left.includes(id));
    if (!effect.effectIds.length)
        next.effects = next.effects.filter((each) => each !== effect);
    return next;
}
/** The Action's choices once its part `id` (a damage, healing or effect row) is gone: no option applies it any more. */
export function forgetPart(configuration, id) {
    return configuration.map(entry => {
        const effect = (entry?.effects ?? []).find((each) => isKeep(each) && each.effectIds?.includes(id));
        if (!effect)
            return entry;
        const effectIds = effect.effectIds.filter((each) => each !== id);
        const made = { ...effect, effectIds, ...(effect.keep ? { keep: Object.fromEntries(Object.entries(effect.keep).map(([value, ids]) => [value, [ids].flat().filter(each => each !== id)])) } : {}) };
        return { ...entry, effects: entry.effects.flatMap((each) => ((each !== effect) ? [each] : effectIds.length ? [made] : [])) };
    });
}
