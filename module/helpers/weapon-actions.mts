/**
 * Weapon actions (the `weaponActions` world setting, off by default): more attacks a weapon its creature is proficient with
 * can make, each once per Short Rest. `WILDPATH.WEAPON_ACTIONS` (config.mjs) is the whole list; nothing here knows one by
 * name. Each is the weapon's own attack with the row's `action` laid over it, built by the authority from the creature and
 * `common:weapon:<row>:<weapon Action's Item id>`, so a client can name one but never supply its rules.
 */
import {actorAbilityModifier, actorProficiencyBonus, attackAbility, attackProficient, weaponForms} from "./combat-statistics.mjs";
import {actionDefinitionActivationCost, actionDefinitionFromAction} from "./action-definitions.mjs";
import {evaluatePredicate} from "./predicates.mjs";
import {weaponLostToForm} from "./transformations.mjs";
import {weaponMasteryOf} from "./weapon-mastery.mjs";
import {WILDPATH} from "../config.mjs";

type Data = Record<string, unknown>;
type Way = Array<{capability?: string; amount?: number}>;
interface Attack extends Data {type?: string; statistic?: string; properties?: string[];
  weapon?: {category?: string; base?: string; mastery?: string; melee?: boolean} | null}
interface Definition extends Data {attack?: Attack | null; tags?: string[]; damage?: Array<{damageType?: string; provenance?: string}>;
  range?: {distance?: {value?: number; unit?: string}} & Data; costs?: {allOf?: Way; anyOf?: Way[]}; effects?: Data[]; requires?: unknown; metadata?: Data;
  save?: Data | null; area?: Data | null}
interface WeaponItem {id?: string | null; type?: string; name?: string; flags?: {wildpath?: Data}; effects?: unknown;
  system?: {active?: boolean; definition?: Definition | null; ruleElements?: unknown[]}}
interface Pool {id?: string; value?: number}
interface Wielder {uuid?: string; type?: string; items?: Iterable<WeaponItem>; system?: {training?: {masteries?: string[]}; pools?: Pool[]};
  _source?: {system?: {pools?: Pool[]}}}
/** `hint`: what its tooltip says it does. `when`: the weapons it is for, a predicate over their tags (weaponTags). `reach`: feet its melee attack reaches farther. */
export interface WeaponActionRow {name: string; hint?: string; img: string; when: unknown; reach?: number; action: Definition}
/** Whose weapons have them: nobody's, the characters', or every creature's. */
export type WeaponActionsFor = "off" | "characters" | "all";

const rows = () => (WILDPATH as unknown as {WEAPON_ACTIONS: Record<string, WeaponActionRow>}).WEAPON_ACTIONS;
const poolOf = (key: string) => `weapon-action.${key}`;
/** Whether a resource is one of these' uses, which its button shows, not a counter. */
export const isWeaponActionPool = (id: unknown) => String(id).startsWith("weapon-action.");

/** The world's setting, "off" where there is none. */
export function weaponActionsSetting(settings: {get(scope: string, key: string): unknown} | null | undefined): WeaponActionsFor {
  try {
    const value = settings?.get("wildpath", "weaponActions");
    return ((value === "characters") || (value === "all")) ? value : "off";
  } catch ( _error ) { return "off"; }
}

/**
 * What a row's `when` sees of a weapon attack: `melee` or `ranged`, `category:martial`, `base:longsword`, `melee-weapon`, its
 * properties (`heavy`), its Action's tags, `damage:slashing`, `reach` past 5 feet, and `mastery:topple` while its creature uses that.
 */
function weaponTags(actor: Wielder, {attack, damage, range, tags=[]}: Definition) {
  const {weapon} = attack!;
  const mastery = weaponMasteryOf(attack as never, actor);
  const base = damage?.find(part => part.provenance === "weapon-base") ?? damage?.[0];
  return [...tags, attack!.type, `category:${weapon!.category}`, weapon!.base && `base:${weapon!.base}`, weapon!.melee && "melee-weapon",
    ...(attack!.properties ?? []), base?.damageType && `damage:${base.damageType}`,
    (attack!.type === "melee") && (Number(range?.distance?.value) > 5) && "reach", mastery && `mastery:${mastery}`].filter(Boolean) as string[];
}

/** The rows a creature can use with one of its Items: a weapon's attack it is proficient with. With `unready`, one put away or lost to its form too. */
function rowsFor(actor: Wielder, item: WeaponItem, whose: WeaponActionsFor, unready=false): string[] {
  const definition = item.system?.definition;
  const category = definition?.attack?.weapon?.category;
  if ( (whose === "off") || ((whose === "characters") && (actor.type !== "character")) || (item.type !== "action") || (!unready && ((item.system?.active === false) || weaponLostToForm(item, actor)))
    || !category || (category === "improvised") || (definition!.attack!.statistic !== "weapon") ) return [];
  // Its other forms too, as its attack: a rule on the Longsword (Pact of the Blade) reaches its two-handed attack.
  const forms = (weaponForms as (item: WeaponItem, items: unknown) => WeaponItem[])(item, actor.items).map(form => `weapon:${form.flags?.wildpath?.grantedBy ?? form.id}`);
  if ( !(attackProficient as (actor: unknown, attack: unknown, tags: string[]) => boolean)(actor, definition!.attack, forms) ) return [];
  const tags = weaponTags(actor, definition!);
  return Object.entries(rows()).filter(([, {when}]) => (evaluatePredicate as (predicate: unknown, context: Data) => {ok: boolean})(when, {tags}).ok).map(([key]) => key);
}

/** The ids (commonAction's) of every weapon action a creature has now, by weapon. */
export function weaponActionIds(actor: unknown, whose: WeaponActionsFor): string[] {
  if ( whose === "off" ) return [];
  return [...((actor as Wielder).items ?? [])].flatMap(item => rowsFor(actor as Wielder, item, whose).map(key => `weapon:${key}:${item.id}`));
}

/** The uses of a creature's weapon actions, as what grants pools reads them: one each, back after a Short Rest, whichever weapon makes it. */
export function weaponActionGrants(actor: unknown, whose: WeaponActionsFor, localize=(key: string) => key) {
  if ( whose === "off" ) return [];
  const wielder = actor as Wielder;
  // Those of a weapon put away (or lost to a form) too, and one used with a weapon it no longer has, until a rest: neither putting it away nor
  // handing it over and back gives a use back. The stored count is read: with no grant its maximum, and so its value, is 0.
  const spent = ((whose === "all") || (wielder.type === "character")) ? (wielder._source?.system?.pools ?? wielder.system?.pools ?? [])
    .filter(({id, value}) => isWeaponActionPool(id) && !((value ?? 0) > 0)).map(({id}) => String(id).slice(poolOf("").length)) : [];
  const keys = new Set([...[...(wielder.items ?? [])].flatMap(item => rowsFor(wielder, item, whose, true)), ...spent.filter(key => rows()[key])]);
  return [...keys].map(key => ({schemaVersion: 1, id: poolOf(key), type: "GrantResource",
    data: {resourceId: poolOf(key), label: localize(rows()[key]!.name), maximum: 1, recovery: "shortRest"}}));
}

/**
 * The weapon action `id` (`weapon:<row>:<Item id>`) as an Action of `actor`, as commonAction gives one, or null when it has none
 * such. `weaponItem` is the weapon's Action: attackTags reads the weapon from it, and the bar shows this beside it. It keeps that Action's definition id, flags and
 * rules, so what counts on the weapon counts on it. A `save` of the row without a DC has the attack's: 8 + its ability
 * modifier + Proficiency Bonus. An `area` without a size is the weapon's reach.
 */
export function weaponAction(actor: unknown, id: string, {localize=(key: string) => key, whose="off"}: {localize?: (key: string) => string; whose?: WeaponActionsFor}={}) {
  const [, key="", itemId=""] = id.split(":");
  const wielder = (actor ?? {}) as Wielder;
  const item = [...(wielder.items ?? [])].find(each => each.id === itemId);
  if ( !item || !rowsFor(wielder, item, whose).includes(key) ) return null;
  const row = rows()[key]!;
  const weapon = structuredClone(item.system!.definition!);
  // Its effects are named here, and so is what they do later (a bleeding turn): the cards and sheets show a name as it is.
  const named = (_key: string, value: unknown) => ((typeof value === "string") && value.startsWith("WILDPATH.")) ? localize(value) : value;
  const own: typeof row.action = {...structuredClone(row.action), ...(row.action.effects ? {effects: JSON.parse(JSON.stringify(row.action.effects), named)} : {})};
  const name = localize(row.name);
  const attack = {...weapon.attack, ...own.attack};
  // It takes the place of the attack in what the weapon costs, or costs what it says itself.
  const ways = (own.costs?.anyOf ?? (own.costs?.allOf ? [own.costs.allOf] : null) ?? weapon.costs?.anyOf ?? [weapon.costs?.allOf ?? []])
    .map(way => [...way, {capability: poolOf(key), amount: 1}]);
  const reach = {value: (Number(weapon.range?.distance?.value) || 5) + (row.reach ?? 0), unit: weapon.range?.distance?.unit ?? "ft"};
  const dc = {value: 8 + ((actorAbilityModifier as (actor: unknown, ability: unknown) => number | null)(wielder, (attackAbility as (actor: unknown, attack: unknown) => unknown)(wielder, attack)) ?? 0)
    + (actorProficiencyBonus as (actor: unknown) => number)(wielder)};
  const definition: Definition = {...weapon, ...own, label: name, attack, costs: (ways.length > 1) ? {anyOf: ways} : {allOf: ways[0]!},
    tags: [...(weapon.tags ?? []), ...(own.tags ?? []), "weapon-action", `weapon-action:${key}`],
    effects: [...(weapon.effects ?? []), ...(own.effects ?? [])],
    ...((row.reach && !own.range) ? {range: {...weapon.range, distance: reach}} : {}),
    ...(own.save ? {save: {dc, ...own.save}} : {}),
    ...(own.area ? {area: {size: reach, ...own.area}} : {}),
    ...((weapon.requires && own.requires) ? {requires: {all: [weapon.requires, own.requires]}} : {}),
    ...((weapon.metadata || own.metadata) ? {metadata: {...weapon.metadata, ...own.metadata}} : {}),
    // What it applies came from its creature.
    ...(wielder.uuid ? {source: {type: "actor", ref: `uuid:${wielder.uuid}`, uuid: wielder.uuid}} : {})};
  const action = {id: `common-${id}`, uuid: `common:${id}`, type: "action", name, img: row.img, weaponItem: itemId,
    flags: {wildpath: {...item.flags?.wildpath}},
    activationCost: {} as Data, effects: item.effects, system: {active: true, definition,
      description: [row.hint, "WILDPATH.WEAPONACTION.Uses"].flatMap(key => key ? [localize(key)] : []).join(" "), ruleElements: item.system!.ruleElements ?? []}, actor};
  const read = (actionDefinitionFromAction as (item: unknown) => {definition?: Data})(action).definition ?? definition;
  action.activationCost = (actionDefinitionActivationCost as (definition: Data) => Data)(read);
  return action;
}
