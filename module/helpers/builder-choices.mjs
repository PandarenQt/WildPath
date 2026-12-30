/**
 * The choices an Action asks its user as it is used, as the Homebrew Builder's rows (action-builder.mts): the creatures a
 * transformation or a summon picks from.
 */
import { clone, nextRowId } from "./builder-rows.mjs";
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
    return entry.options.map(optionValue);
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
    if (!entry && (uuids.length < 2))
        return { ...rest, ...(uuids.length ? { [ref]: uuids[0] } : {}) };
    const stored = new Map((entry?.options ?? []).map((option) => [optionValue(option), option]));
    const options = uuids.map(uuid => stored.get(uuid) ?? { id: uuid, label: nameOf?.(uuid) ?? uuid });
    const taken = choicesOf(next).some(each => each?.id === id);
    const made = { ...(entry ? clone(entry) : { id: taken ? nextRowId(choicesOf(next), id) : id, type: "select-one", label, required: true }), options };
    next.configuration = entry ? choicesOf(next).map(each => (each === entry ? made : each)) : [...choicesOf(next), made];
    return { ...rest, choiceId: made.id };
}
