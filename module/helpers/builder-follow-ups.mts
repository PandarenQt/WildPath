/**
 * What goes on after an Action, on the Builder (homebrew-content-builder.md): the Actions it uses once it completes
 * (`uses`), and those a custom effect gives its creature to use later (`grantedActions`). Pure.
 */
import {clone, rowsOf} from "./builder-rows.mjs";

type Data = Record<string, any>;
type Differs = (submitted: unknown, model: unknown) => boolean;

/** The choice of a weapon attack made here, which a use names as `{{weapon}}`. */
const WEAPON = {id: "weapon", type: "select-one", label: "WILDPATH.BUILDER.Uses.Weapon", required: true, options: [], optionsFrom: {type: "weapons", each: "attack"}, effects: [{type: "bindChoice"}]};
/** What a use's `action` says for that choice, before the choice is there. */
export const WEAPON_USE = "{{weapon}}";
const tokenOf = (action: unknown) => /^\{\{(.+)\}\}$/.exec(String(action ?? ""))?.[1] ?? null;
const bindingOf = (entry: Data) => (((entry?.optionsFrom?.type === "weapons") && (entry.optionsFrom.each === "attack"))
  ? (entry.effects ?? []).find((effect: Data) => effect?.type === "bindChoice") : null);
const usesToken = (uses: Data[] | undefined, entry: Data) => (uses ?? []).some(use => tokenOf(use?.action) === (bindingOf(entry)?.token ?? entry.id));

/** The weapon choices a use of the Action reads, which its row stands for. */
export const weaponChoices = (definition: Data): Data[] => (definition.configuration ?? []).filter((entry: Data) => bindingOf(entry) && usesToken(definition.uses, entry));
/** Whether a weapon choice is as this Builder makes one, but for its words. */
export const plainWeaponChoice = (entry: Data) => {
  const {label: _label, ...rest} = entry;
  const {label: _made, ...plain} = WEAPON;
  return JSON.stringify(Object.entries(rest).sort()) === JSON.stringify(Object.entries(plain).sort());
};

/** The Actions it uses as rows. */
export const useRows = (definition: Data) => ((definition.uses ?? []) as Data[]).map(use => ({action: String(use?.action ?? ""), target: String(use?.target ?? "same"), missed: use?.when === "missed", anyRange: use?.anyRange === true}));

/** The definition with `uses`, its weapon choice made when a use first names one and gone with the last that did, unless another part reads it. */
function withUses(definition: Data, uses: Data[]): Data {
  const {uses: before, configuration, ...next}: Data = definition;
  const elsewhere = JSON.stringify(next);
  const choices = ((configuration ?? []) as Data[]).filter(entry => !bindingOf(entry) || !usesToken(before, entry) || usesToken(uses, entry)
    || elsewhere.includes(`{{${bindingOf(entry)!.token ?? entry.id}}}`));
  if ( uses.some(use => use.action === WEAPON_USE) && !choices.some(entry => bindingOf(entry) && usesToken([{action: WEAPON_USE}], entry)) ) choices.push(clone(WEAPON));
  return {...next, ...((configuration || choices.length) ? {configuration: choices} : {}), ...(uses.length ? {uses} : {})};
}

/** The definition with the posted rows written over its uses: only what changed. */
export function writeUses(definition: Data, submitted: unknown, differs: Differs): Data {
  const model = useRows(definition);
  const posted = rowsOf(submitted) as Data[];
  return withUses(definition, ((definition.uses ?? []) as Data[]).map((stored, index) => {
    const use: Data = {...stored};
    const changed = (field: keyof typeof model[number]) => (posted[index]?.[field] !== undefined) && differs(posted[index]![field], model[index]![field]);
    if ( changed("action") ) use.action = String(posted[index]!.action);
    if ( changed("target") ) use.target = String(posted[index]!.target);
    if ( changed("missed") ) {
      if ( posted[index]!.missed ) use.when = "missed";
      else delete use.when;
    }
    if ( changed("anyRange") ) {
      if ( posted[index]!.anyRange ) use.anyRange = true;
      else delete use.anyRange;
    }
    return use;
  }));
}

/** One more use: an attack with a weapon picked as it is used. */
export const addUse = (definition: Data): Data => withUses(definition, [...(definition.uses ?? []), {action: WEAPON_USE, target: "pick"}]);
export const removeUse = (definition: Data, index: number): Data => withUses(definition, ((definition.uses ?? []) as Data[]).filter((_use, at) => at !== index));

/** The definition whose custom effect in row `index` also gives `actions` (Item data) while it lasts. */
export function giveActions(definition: Data, index: number, actions: readonly Data[]): Data {
  const next: Data = clone(definition);
  const effect = next.effects?.[index];
  if ( (effect?.type === "effect") && actions.length ) effect.grantedActions = [...(effect.grantedActions ?? []), ...clone(actions)];
  return next;
}

/** Without Action `action` of those the effect in row `index` gives. */
export function takeAction(definition: Data, index: number, action: number): Data {
  const next: Data = clone(definition);
  const effect = next.effects?.[index];
  effect?.grantedActions?.splice(action, 1);
  if ( effect?.grantedActions && !effect.grantedActions.length ) delete effect.grantedActions;
  return next;
}
