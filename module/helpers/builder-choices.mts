/**
 * The choices an Action asks its user as it is used, as the Homebrew Builder's rows (action-builder.mts): the creatures a
 * transformation or a summon picks from.
 */
import {clone, nextRowId} from "./builder-rows.mjs";

type Data = Record<string, any>;
/** What a document's UUID is called, when it is known. */
export type NameOf = ((uuid: string) => string | null | undefined) | null | undefined;

const choicesOf = (definition: Data): Data[] => (Array.isArray(definition.configuration) ? definition.configuration : []);
export const isPickOne = (entry: Data | null | undefined) => ["option", "select-one"].includes(entry?.type);
const optionValue = (option: Data) => String(option?.value ?? option?.id ?? "");

/** The choice a part (`transform`, `summon`) reads its creature from, or null. */
export const creatureChoice = (definition: Data, part: Data | null | undefined) =>
  (part?.choiceId ? choicesOf(definition).find(entry => entry?.id === part.choiceId) ?? null : null);

/**
 * The creatures (UUIDs) a part names: its one (`ref`: "formRef", "actorRef"), or those its choice offers; null when a die,
 * or a search of the creatures there are, decides which.
 */
export function creaturesOf(definition: Data, part: Data | null | undefined, ref: string): string[] | null {
  if ( !part?.choiceId ) return part?.[ref] ? [String(part[ref])] : [];
  const entry = creatureChoice(definition, part);
  if ( !isPickOne(entry) || !Array.isArray(entry!.options) || entry!.optionsFrom || (definition.draw?.choiceId === entry!.id) ) return null;
  return entry!.options.map(optionValue);
}

/** The definition's choices without a part's own, which nothing else reads. */
export function dropCreatureChoice(next: Data, part: Data | null | undefined) {
  if ( !part?.choiceId ) return;
  next.configuration = choicesOf(next).filter(entry => entry?.id !== part.choiceId);
  if ( next.draw?.choiceId === part.choiceId ) next.draw = null;
}

/**
 * `part` naming the creatures `uuids`: one by itself, more as a choice its user makes. A choice there already stays one, and
 * each creature it keeps stays as it was, with its label and whatever picking it changes.
 */
export function withCreatures(next: Data, part: Data, ref: string, uuids: readonly string[], {id, label, nameOf}: {id: string; label: string; nameOf?: NameOf}): Data {
  const {[ref]: _one, choiceId, ...rest} = part;
  const entry = creatureChoice(next, part);
  if ( !entry && (uuids.length < 2) ) return {...rest, ...(uuids.length ? {[ref]: uuids[0]} : {})};
  const stored = new Map<string, Data>((entry?.options ?? []).map((option: Data) => [optionValue(option), option]));
  const options = uuids.map(uuid => stored.get(uuid) ?? {id: uuid, label: nameOf?.(uuid) ?? uuid});
  const taken = choicesOf(next).some(each => each?.id === id);
  const made: Data = {...(entry ? clone(entry) : {id: taken ? nextRowId(choicesOf(next), id) : id, type: "select-one", label, required: true}), options};
  next.configuration = entry ? choicesOf(next).map(each => (each === entry ? made : each)) : [...choicesOf(next), made];
  return {...rest, choiceId: made.id};
}
