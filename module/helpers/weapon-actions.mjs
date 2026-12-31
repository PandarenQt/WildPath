/**
 * Weapon actions (the `weaponActions` world setting, off by default): more attacks a weapon its creature is proficient with
 * can make, each once per Short Rest. `WILDPATH.WEAPON_ACTIONS` (config.mjs) is the whole list; nothing here knows one by
 * name. Each is the weapon's own attack with the row's `action` laid over it, built by the authority from the creature and
 * `common:weapon:<row>:<weapon Action's Item id>`, so a client can name one but never supply its rules.
 */
import { actorAbilityModifier, actorProficiencyBonus, attackAbility, attackProficient, weaponForms } from "./combat-statistics.mjs";
import { actionDefinitionActivationCost, actionDefinitionFromAction } from "./action-definitions.mjs";
import { evaluatePredicate } from "./predicates.mjs";
import { weaponLostToForm } from "./transformations.mjs";
import { weaponMasteryOf } from "./weapon-mastery.mjs";
import { WILDPATH } from "../config.mjs";
const rows = () => WILDPATH.WEAPON_ACTIONS;
const poolOf = (key) => `weapon-action.${key}`;
/** Whether a resource is one of these' uses, which its button shows, not a counter. */
export const isWeaponActionPool = (id) => String(id).startsWith("weapon-action.");
/** The world's setting, "off" where there is none. */
export function weaponActionsSetting(settings) {
    try {
        const value = settings?.get("wildpath", "weaponActions");
        return ((value === "characters") || (value === "all")) ? value : "off";
    }
    catch (_error) {
        return "off";
    }
}
/**
 * What a row's `when` sees of a weapon attack: `melee` or `ranged`, `category:martial`, `base:longsword`, `melee-weapon`, its
 * properties (`heavy`), its Action's tags, `damage:slashing`, `reach` past 5 feet, and `mastery:topple` while its creature uses that.
 */
function weaponTags(actor, { attack, damage, range, tags = [] }) {
    const { weapon } = attack;
    const mastery = weaponMasteryOf(attack, actor);
    const base = damage?.find(part => part.provenance === "weapon-base") ?? damage?.[0];
    return [...tags, attack.type, `category:${weapon.category}`, weapon.base && `base:${weapon.base}`, weapon.melee && "melee-weapon",
        ...(attack.properties ?? []), base?.damageType && `damage:${base.damageType}`,
        (attack.type === "melee") && (Number(range?.distance?.value) > 5) && "reach", mastery && `mastery:${mastery}`].filter(Boolean);
}
/** The rows a creature can use with one of its Items: a weapon's attack it is proficient with. With `unready`, one put away or lost to its form too. */
function rowsFor(actor, item, whose, unready = false) {
    const definition = item.system?.definition;
    const category = definition?.attack?.weapon?.category;
    if ((whose === "off") || ((whose === "characters") && (actor.type !== "character")) || (item.type !== "action") || (!unready && ((item.system?.active === false) || weaponLostToForm(item, actor)))
        || !category || (category === "improvised") || (definition.attack.statistic !== "weapon"))
        return [];
    // Its other forms too, as its attack: a rule on the Longsword (Pact of the Blade) reaches its two-handed attack.
    const forms = weaponForms(item, actor.items).map(form => `weapon:${form.flags?.wildpath?.grantedBy ?? form.id}`);
    if (!attackProficient(actor, definition.attack, forms))
        return [];
    const tags = weaponTags(actor, definition);
    return Object.entries(rows()).filter(([, { when }]) => evaluatePredicate(when, { tags }).ok).map(([key]) => key);
}
/** The ids (commonAction's) of every weapon action a creature has now, by weapon. */
export function weaponActionIds(actor, whose) {
    if (whose === "off")
        return [];
    return [...(actor.items ?? [])].flatMap(item => rowsFor(actor, item, whose).map(key => `weapon:${key}:${item.id}`));
}
/** The uses of a creature's weapon actions, as what grants pools reads them: one each, back after a Short Rest, whichever weapon makes it. */
export function weaponActionGrants(actor, whose, localize = (key) => key) {
    if (whose === "off")
        return [];
    const wielder = actor;
    // Those of a weapon put away (or lost to a form) too, and one used with a weapon it no longer has, until a rest: neither putting it away nor
    // handing it over and back gives a use back. The stored count is read: with no grant its maximum, and so its value, is 0.
    const spent = ((whose === "all") || (wielder.type === "character")) ? (wielder._source?.system?.pools ?? wielder.system?.pools ?? [])
        .filter(({ id, value }) => isWeaponActionPool(id) && !((value ?? 0) > 0)).map(({ id }) => String(id).slice(poolOf("").length)) : [];
    const keys = new Set([...[...(wielder.items ?? [])].flatMap(item => rowsFor(wielder, item, whose, true)), ...spent.filter(key => rows()[key])]);
    return [...keys].map(key => ({ schemaVersion: 1, id: poolOf(key), type: "GrantResource",
        data: { resourceId: poolOf(key), label: localize(rows()[key].name), maximum: 1, recovery: "shortRest" } }));
}
/**
 * The weapon action `id` (`weapon:<row>:<Item id>`) as an Action of `actor`, as commonAction gives one, or null when it has none
 * such. `weaponItem` is the weapon's Action: attackTags reads the weapon from it, and the bar shows this beside it. It keeps that Action's definition id, flags and
 * rules, so what counts on the weapon counts on it. A `save` of the row without a DC has the attack's: 8 + its ability
 * modifier + Proficiency Bonus. An `area` without a size is the weapon's reach.
 */
export function weaponAction(actor, id, { localize = (key) => key, whose = "off" } = {}) {
    const [, key = "", itemId = ""] = id.split(":");
    const wielder = (actor ?? {});
    const item = [...(wielder.items ?? [])].find(each => each.id === itemId);
    if (!item || !rowsFor(wielder, item, whose).includes(key))
        return null;
    const row = rows()[key];
    const weapon = structuredClone(item.system.definition);
    // Its effects are named here, and so is what they do later (a bleeding turn): the cards and sheets show a name as it is.
    const named = (_key, value) => ((typeof value === "string") && value.startsWith("WILDPATH.")) ? localize(value) : value;
    const own = { ...structuredClone(row.action), ...(row.action.effects ? { effects: JSON.parse(JSON.stringify(row.action.effects), named) } : {}) };
    const name = localize(row.name);
    const attack = { ...weapon.attack, ...own.attack };
    // It takes the place of the attack in what the weapon costs, or costs what it says itself.
    const ways = (own.costs?.anyOf ?? (own.costs?.allOf ? [own.costs.allOf] : null) ?? weapon.costs?.anyOf ?? [weapon.costs?.allOf ?? []])
        .map(way => [...way, { capability: poolOf(key), amount: 1 }]);
    const reach = { value: (Number(weapon.range?.distance?.value) || 5) + (row.reach ?? 0), unit: weapon.range?.distance?.unit ?? "ft" };
    const dc = { value: 8 + (actorAbilityModifier(wielder, attackAbility(wielder, attack)) ?? 0)
            + actorProficiencyBonus(wielder) };
    const definition = { ...weapon, ...own, label: name, attack, costs: (ways.length > 1) ? { anyOf: ways } : { allOf: ways[0] },
        tags: [...(weapon.tags ?? []), ...(own.tags ?? []), "weapon-action", `weapon-action:${key}`],
        effects: [...(weapon.effects ?? []), ...(own.effects ?? [])],
        ...((row.reach && !own.range) ? { range: { ...weapon.range, distance: reach } } : {}),
        ...(own.save ? { save: { dc, ...own.save } } : {}),
        ...(own.area ? { area: { size: reach, ...own.area } } : {}),
        ...((weapon.requires && own.requires) ? { requires: { all: [weapon.requires, own.requires] } } : {}),
        ...((weapon.metadata || own.metadata) ? { metadata: { ...weapon.metadata, ...own.metadata } } : {}),
        // What it applies came from its creature.
        ...(wielder.uuid ? { source: { type: "actor", ref: `uuid:${wielder.uuid}`, uuid: wielder.uuid } } : {}) };
    const action = { id: `common-${id}`, uuid: `common:${id}`, type: "action", name, img: row.img, weaponItem: itemId,
        flags: { wildpath: { ...item.flags?.wildpath } },
        activationCost: {}, effects: item.effects, system: { active: true, definition,
            description: [row.hint, "WILDPATH.WEAPONACTION.Uses"].flatMap(key => key ? [localize(key)] : []).join(" "), ruleElements: item.system.ruleElements ?? [] }, actor };
    const read = actionDefinitionFromAction(action).definition ?? definition;
    action.activationCost = actionDefinitionActivationCost(read);
    return action;
}
