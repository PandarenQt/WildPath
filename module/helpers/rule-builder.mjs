/**
 * The Homebrew Builder's rule rows (homebrew-content-builder.md, third slice): RuleElements as plain rows a
 * non-programmer can fill in ("+1 to AC", "resistance to fire", "allies within 10 ft gain +1 AC"), and the writer
 * that folds submitted rows back into the stored list. Like the Action Builder it is an overlay: a field the user
 * left unchanged writes nothing, so whatever a row does not show survives and an unchanged form gives back the
 * stored list. Rows match stored rules by position; an aura's nested rules are rows of their own.
 */
import { ALIGNMENT_WORDS } from "./creature-facts.mjs";
import { formatFormula, parseFormula } from "./formula.mjs";
import { VALUE_EXPRESSION_CODES, evaluateValueExpression, withEventNumbers } from "./value-expressions.mjs";
import { modifierDice } from "./modifiers.mjs";
import { WILDPATH } from "../config.mjs";
import { DEFAULT_RULE_ELEMENT_REGISTRY, LIMITED_SENSES, SITUATIONAL_DOMAINS, evaluateRuleElement, normalizeRuleElementType, placeRuleProblem, standingAuraRule, validateRuleElementDefinition } from "./rule-elements.mjs";
import { defaultTriggerData, triggerGaps, triggerToRow, writeTrigger } from "./trigger-builder.mjs";
import { clone, loose, nextRowId, number, rowsOf } from "./builder-rows.mjs";
import { validateActionDefinition } from "./action-definitions.mjs";
const TYPE_OF_KIND = { bonus: "Modifier", rollMode: "RollMode", resistance: "GrantResistance",
    immunity: "GrantImmunity", vulnerability: "GrantVulnerability", conditionImmunity: "ConditionImmunity", reveal: "Reveal",
    speed: "GrantMovement", sense: "GrantSense", language: "GrantLanguage", resource: "GrantResource", extraDamage: "ExtraDamage", abilityScore: "AbilityScore",
    forbid: "Forbid", light: "GrantLight", cap: "ResourceCap", armorClass: "ArmorClass", rollOutcome: "RollOutcome",
    proficiency: "Proficiency", unaffected: "Unaffected", allow: "Allow", aura: "Aura", trigger: "Trigger", testOffer: "TestOffer",
    attunement: "AttunementRequirement", creatureType: "CreatureType", attunementGroup: "AttunementGroup", unremovable: "Unremovable", unseen: "Unseen", compel: "Compel",
    controlCreature: "ControlCreature", companionLimit: "CompanionLimit" };
const KIND_OF_TYPE = Object.fromEntries(Object.entries(TYPE_OF_KIND).map(([kind, type]) => [type, kind]));
export const RULE_KINDS = Object.freeze(Object.keys(TYPE_OF_KIND));
/**
 * The kinds an aura passes on to the creatures in it: only these are read from the auras around a creature (auraOwners), the
 * last three as rules it stands with (standingAuraRule).
 */
export const AURA_KINDS = Object.freeze(["bonus", "rollMode", "resistance", "immunity", "vulnerability", "conditionImmunity", "extraDamage", "speed", "cap", "trigger"]);
/** Who alone an aura reaches (`eligible`), besides those with one condition, by key. */
export const AURA_ONLY = Object.freeze({
    "@controlled": { any: [{ equals: { path: "controlledBySource", value: true } }, { equals: { path: "summonedBySource", value: true } }] },
    "@bonded": { equals: { path: "bondedToSource", value: true } },
    "@others": { not: { equals: { path: "isSource", value: true } } }
});
const auraOnly = (eligible) => (!eligible ? ""
    : Object.entries(AURA_ONLY).find(([, known]) => JSON.stringify(known) === JSON.stringify(eligible))?.[0]
        ?? (((Object.keys(eligible).length === 1) && (typeof eligible.hasCondition === "string")) ? eligible.hasCondition : null));
export const DAMAGE_DOMAINS = Object.freeze(["damage", "damage.melee", "damage.ranged", "damage.weapon", "damage.spell"]);
export const MOVEMENT_MODES = Object.freeze(["walk", "fly", "swim", "climb", "burrow"]);
/** What a ceiling row (`ResourceCap`) can hold down, one checkbox each; another pool is typed by its id. */
export const CAP_RESOURCES = Object.freeze(["movement", "action", "bonus", "reaction", "healing", "temporaryHealth", "deathSaves", "attacks",
    "standing", "mounting", "crawling"]);
/** What an `ArmorClass` value is: a way to work the AC out, armor worn, or the lowest it can be. */
export const ARMOR_CLASS_KINDS = Object.freeze(["unarmored", "armor", "minimum"]);
const ATTACK_DOMAINS = ["attack", "attack.melee", "attack.ranged", "attack.weapon", "attack.spell"];
/**
 * The forced outcomes a `RollOutcome` row offers: the domains each is read on (`saves`: `save` and each ability's;
 * `tests`: those and checks; `d20`: attacks too; `rolls`: also those against its creature), its number (`number`: the data key, from `min` to `max`, `initial` when new), and its
 * damage types (`types`; "optional" when none means any). `optional`: its number may be left out. `fromTypes`: the types it
 * changes; `critical`: only on a Critical Hit. "critical-widen" is `critical-range`'s `widen`. A healing domain has none of
 * those choices (`onHealing`).
 */
export const ROLL_OUTCOMES = Object.freeze({
    "critical-range": { on: ATTACK_DOMAINS, number: "threshold", min: 2, max: 20, initial: 19 },
    "critical-widen": { on: ATTACK_DOMAINS, number: "widen", min: 1, max: 18, initial: 1 },
    "critical-dice": { on: DAMAGE_DOMAINS, number: "dice", min: 1, max: 10, initial: 1, types: true },
    "critical-undoubled": { on: DAMAGE_DOMAINS },
    "ability-damage": { on: DAMAGE_DOMAINS.filter(domain => domain !== "damage.spell") },
    "critical-on-margin": { on: ATTACK_DOMAINS, number: "margin", min: 1, max: 30, initial: 10 },
    "critical-on-doubles": { on: ATTACK_DOMAINS },
    "no-critical": { on: ["attacked", ...ATTACK_DOMAINS] },
    "automatic-miss": { on: ["attacked", ...ATTACK_DOMAINS] },
    "minimum-natural": { on: "d20", number: "threshold", min: 1, max: 20, initial: 10 },
    "damage-types": { on: DAMAGE_DOMAINS, types: true, fromTypes: true, critical: true },
    "reroll-damage-die": { on: [...DAMAGE_DOMAINS, "attacked"], number: "threshold", min: 1, max: 20, initial: 1, optional: true, types: "optional" },
    "ignore-resistance": { on: [...DAMAGE_DOMAINS, "damage.received"], types: true },
    "ignore-immunity": { on: [...DAMAGE_DOMAINS, "damage.received"], types: true },
    "lower-immunity": { on: [...DAMAGE_DOMAINS, "damage.received"], types: true },
    "ignore-reduction": { on: DAMAGE_DOMAINS, types: "optional" },
    half: { on: DAMAGE_DOMAINS },
    "leaves-one": { on: DAMAGE_DOMAINS },
    "no-last-stand": { on: DAMAGE_DOMAINS, types: "optional", critical: true },
    maximum: { number: "count", min: 1, max: 10, optional: true, types: "optional", on: [...DAMAGE_DOMAINS, "healing", "healing.spell", "healing.received", "healing.hitDie"] },
    double: { on: [...DAMAGE_DOMAINS, "healing.hitDie"] },
    "roll-twice": { on: ["healing.hitDie"] },
    "minimum-die": { on: ["healing.hitDie"], number: "threshold", min: 2, max: 12, initial: 2 },
    "automatic-success": { on: "tests" },
    "automatic-failure": { on: "tests" },
    evasion: { on: "saves" },
    "none-on-success": { on: "saves" },
    "critical-on-hit": { on: ["attacked", ...ATTACK_DOMAINS] },
    "no-advantage": { on: "rolls" },
    "no-disadvantage": { on: "rolls" }
});
/** Statistics worked out while a creature is prepared, before the auras around it are read, or read without them; of them an aura gives Speeds alone. */
const prepared = (domain) => /^(resources|movement|speed|reach|range|dc|spells|breath|carrying|attunement)(\.|$)/.test(domain);
/**
 * What a row of `kind` can apply to, as the engine's statistic domains; a `rollOutcome` row's follow its `outcome`, and one
 * inside an aura (`inAura`) has only those an aura reaches.
 */
export function ruleDomains(kind, abilities = [], outcome = "", { inAura = false } = {}) {
    if (inAura)
        return ruleDomains(kind, abilities, outcome).filter(domain => !prepared(domain) || standingAuraRule({ type: TYPE_OF_KIND[kind], data: { domains: [domain] } }));
    if (kind === "rollOutcome") {
        const on = ROLL_OUTCOMES[outcome]?.on ?? [];
        if (typeof on !== "string")
            return [...on];
        const saves = ["save", ...abilities.map(ability => `save.${ability}`), "save.death"];
        const checks = ["check.proficient", ...ruleDomains("rollMode", abilities).filter(domain => domain.split(".")[0] === "check")];
        return on === "saves" ? saves : [...((on === "rolls") ? ["attacked"] : []), ...(["d20", "rolls"].includes(on) ? ATTACK_DOMAINS : []), ...saves, ...checks];
    }
    // `tool`: a tool typed by name beside it (`tool.<name>`).
    if (kind === "proficiency")
        return [...Object.keys(WILDPATH.SKILLS ?? {}).map(skill => `check.${skill}`),
            "save", ...abilities.map(ability => `save.${ability}`), "tool", "weapon.simple", "weapon.martial", "weapon.{item}", "armor.light", "armor.medium",
            "armor.heavy", "armor.shield"];
    // Skills are CONFIG.WILDPATH's (the same object), so a skill a world adds is offered too.
    const skills = Object.keys(WILDPATH.SKILLS ?? {});
    const d20 = ["attack", "attack.melee", "attack.ranged", "attack.weapon", "attack.spell", "save", ...abilities.map(ability => `save.${ability}`),
        "check", ...abilities.map(ability => `check.${ability}`), ...skills.map(skill => `check.${skill}`), "initiative"];
    // `perceived`: on checks made to perceive its bearer (a search for it: the Cloak of Elvenkind).
    // `checked`: on checks made about its bearer, whoever the roller targets (a sphinx's Inscrutable: Insight).
    if (kind === "rollMode")
        return [...d20, "attacked", "perceived", "checked", "checked.insight"];
    // `attacked`: on attacks against its bearer (a mark's extra damage).
    if (kind === "extraDamage")
        return [...DAMAGE_DOMAINS, "attacked"];
    return [...d20, "perceived", "passive", "passive.perception", "dc.spell", "dc.feature", "dc.escape", "defense.ac", "resources.health.max", "resources.movement.max", "movement.free", "speed.dash.feet", "reach", "spells.prepared", "breath", "reach.touch",
        "range", "range.normal", "range.long", "range.multiplier", "ammunition", "defense.damageThreshold",
        "healing.received.ceiling", "temporaryHealth.received", "fall.ignored", "fall.glide", "attunement.max", "castingLevel", "castingLevel.slot", "castingLevel.ceiling", "concentration.max", "pushed", "pushed.away", "pushed.toward", ...DAMAGE_DOMAINS];
}
/** What a `testOffer` row's roll can change by, and whose rolls it reaches ("": its own, and with a range its allies'). */
export const OFFER_CHANGES = Object.freeze(["add", "reroll", "setNatural", "succeed", "fail", "advantage", "disadvantage", "normal"]);
/** Those made before the roll (`before`). */
export const OFFERS_BEFORE = Object.freeze(["advantage", "disadvantage", "normal"]);
/** The sides a change may be offered on beside its own: only a rule for foes alone decides their roll. */
export const offerSides = (change) => ((change === "succeed") ? [] : (change === "fail") ? ["foes"] : (change === "setNatural") ? ["", "foes"] : ["", "both", "foes"]);
const OFFER_TESTS = Object.freeze([["attack", "offerAttack"], ["check", "offerCheck"], ["save", "offerSave"]]);
/** A `TestOffer`'s data as its row's fields. What it adds is one text: a number, a formula, or dice. */
function offerFields(data) {
    const change = data.before ? String(data.before) : ["reroll", "setNatural", "succeed", "fail", "forceHit", "uncritical"].find(key => data[key]) ?? "add";
    const flat = data.addAbility ? { type: "ability-modifier", ability: data.addAbility } : (data.add ?? ((data.spend && !data.faces) ? 1 : ""));
    const dice = (typeof data.faces === "number") ? { type: "dice", number: number(data.number) ?? 1, faces: data.faces } : null;
    const added = !data.faces ? flat : (!dice || (flat === "")) ? dice
        : { type: "add", terms: [dice, (typeof flat === "number") ? { type: "constant", value: flat } : flat] };
    const amount = (added === "") ? "" : added && amountText(added);
    return {
        ...Object.fromEntries(OFFER_TESTS.map(([test, field]) => [field, [].concat(data.tests ?? []).includes(test)])),
        offerChange: change, offerAmount: amount ?? "", offerAmountReadOnly: (change === "add") && (amount === null),
        offerNatural: number(data.setNatural) ?? "", offerPool: data.pool ?? "", offerUses: number(data.amount) ?? 1,
        offerSpendMax: data.spend ? (number(data.spend.max) ?? 20) : "", offerSpendPer: number(data.spend?.per) ?? 1,
        offerReaction: Boolean(data.reaction), offerRange: number(data.range) ?? "", offerSide: data.side ?? "", offerAnyResult: data.anyResult === true
    };
}
/** How far a `Proficiency` row makes its creature proficient. */
export const PROFICIENCY_ROW_LEVELS = Object.freeze(["proficient", "half", "expertise"]);
/** The creature types, as `system.details.type` has them. */
export const CREATURE_TYPE_IDS = Object.freeze(["aberration", "beast", "celestial", "construct", "dragon", "elemental", "fey", "fiend", "giant",
    "humanoid", "monstrosity", "ooze", "plant", "undead"]);
/**
 * Conditions on an attack's or a damage roll's target, by key (`@target:undead`; "object" beside the creature types), and
 * on the enemies near its creature: only the kinds whose predicates see them offer these (TARGET_KINDS).
 */
export const TARGET_PREDICATES = Object.freeze({
    "@targetFlying": { equals: { path: "attack.targetFlying", value: true } },
    "@targetConcentrating": { equals: { path: "attack.targetConcentrating", value: true } },
    "@targetLarger": { atLeast: { path: "attack.targetLargerBy", value: 1 } },
    "@firstAttack": { equals: { path: "attack.attackedThisTurn", value: false } },
    "@targetMetal": { related: { creature: "target", predicate: { wearing: { metal: true } } } },
    "@targetAlone": { creatureCount: { within: 5, around: "target", atMost: 0 } },
    "@enemiesNear": { atLeast: { path: "enemiesWithin.5", value: 2 } },
    ...Object.fromEntries(["object", ...CREATURE_TYPE_IDS].map(type => [`@target:${type}`, { equals: { path: "attack.targetType", value: type } }])),
    ...Object.fromEntries(ALIGNMENT_WORDS.map(word => [`@targetAligned:${word}`, { equals: { path: "attack.targetAlignment", value: word } }]))
});
/** The creatures a sense notices alone (`of`) or a creature is unseen by (`by`), by key ("from:<condition>": one it gave). */
export const CREATURE_PREDICATES = Object.freeze({
    damaged: { equals: { path: "damaged", value: true } },
    bloodied: { bloodied: true },
    ...Object.fromEntries(CREATURE_TYPE_IDS.map(type => [type, { equals: { path: "actor.system.details.type", value: type } }])),
    ...Object.fromEntries(Object.keys(WILDPATH.CONDITIONS)
        .map(condition => [`from:${condition}`, { equals: { path: `fromSource.${condition}`, value: true } }]))
});
/** Its key, "" for none, null for one only Advanced can show. */
const creatureKey = (predicate) => ((predicate == null) ? "" : (Object.entries(CREATURE_PREDICATES)
    .find(([, known]) => JSON.stringify(known) === JSON.stringify(predicate))?.[0] ?? null));
export const TARGET_KINDS = Object.freeze(["bonus", "rollMode", "extraDamage", "rollOutcome"]);
/** Conditions a row's "while" offers besides a condition on its creature, by key ("@magical": against magic). */
export const WHILE_PREDICATES = Object.freeze({
    "@magical": { tagsAny: ["magical"] },
    "@melee": { tagsAny: ["melee"] },
    "@ranged": { tagsAny: ["ranged"] },
    "@allyNearTarget": { equals: { path: "attack.allyNearTarget", value: true } },
    "@inSunlight": { equals: { path: "inSunlight", value: true } },
    "@inBrightLight": { equals: { path: "inBrightLight", value: true } },
    "@unarmored": { wearing: { armor: false } },
    "@bloodied": { bloodied: true },
    "@day": { timeOfDay: "day" },
    "@night": { timeOfDay: "night" },
    ...Object.fromEntries([2, 3, 4, 5, 6].map(stage => [`@stage:${stage}`, { itemStage: { atLeast: stage } }])),
    ...TARGET_PREDICATES
});
/** Which stages of its Item a row's "while" offers, "@stage:2" from the second on (an Item with more names them in Advanced). */
const STAGE_WHILES = Object.keys(WHILE_PREDICATES).filter(key => key.startsWith("@stage:"));
const LIGHT_WHILES = ["@inSunlight", "@inBrightLight"];
const ATTACK_WHILES = ["@magical", "@melee", "@ranged", "@allyNearTarget", ...LIGHT_WHILES];
/**
 * The WHILE_PREDICATES a rule of `kind` can ever see hold on `domain` (a `testOffer`'s test): what its readers put in the
 * context. Its creature's conditions and gear (`@unarmored`) and the time of day are always seen, and its Item's stage. A domain no row offers is not judged.
 * `@bloodied` needs its Hit Point maximum, so what is worked out before that is (a maximum, a score, a ceiling) never sees it.
 */
export function readableWhiles(kind, domain = "") {
    const family = domain.split(".")[0];
    const own = ["@unarmored", ...((["cap", "abilityScore", "resource"].includes(kind) || (family === "resources")) ? [] : ["@bloodied"]), "@day", "@night", ...STAGE_WHILES];
    // What it has lost of its own defenses, as those are: `damage.received` is no attack of its own.
    if (["resistance", "immunity", "vulnerability"].includes(kind) || (domain === "damage.received"))
        return [...LIGHT_WHILES, ...own];
    if (!["bonus", "rollMode", "extraDamage", "rollOutcome", "testOffer"].includes(kind))
        return own;
    // A melee attack is never a ranged one.
    const never = domain.endsWith(".melee") ? "@ranged" : (domain.endsWith(".ranged") ? "@melee" : "");
    // The enemies counted are the attacker's, and a target alone stands apart from its attacker's other foes and friends, so a
    // rule on attacks against its creature is not offered them.
    const targets = TARGET_KINDS.includes(kind) ? Object.keys(TARGET_PREDICATES).filter(key => (family !== "attacked") || !["@enemiesNear", "@targetAlone"].includes(key)) : [];
    if (["attack", "attacked", "damage"].includes(family))
        return [...ATTACK_WHILES.filter(key => key !== never), ...targets, ...own];
    if (family === "save")
        return (domain === "save.death") ? own : ["@magical", ...LIGHT_WHILES, ...own];
    if (["check", "initiative"].includes(family))
        return ["rollMode", "bonus"].includes(kind) ? [...LIGHT_WHILES, ...own] : own;
    // A shot's ammunition is read with its attack's own tags; a Damage Threshold as its creature's other defenses.
    if (family === "ammunition")
        return ["@magical", "@melee", "@ranged", ...own];
    if (domain === "defense.damageThreshold")
        return [...LIGHT_WHILES, ...own];
    // Armor Class is read with the attack's tags and where its creature stands, not the attacker (resolveActorDefense).
    if ((kind === "bonus") && (family === "defense"))
        return ["@magical", "@melee", "@ranged", ...LIGHT_WHILES, ...own];
    // An Action's reach is read with its own tags alone.
    if (["reach", "range"].includes(family))
        return ["@magical", ...own];
    // The healing's tags reach its Modifiers (receiveHealing), not its `maximum`; a rest's Hit Point Dice have none.
    if ((kind === "bonus") && ["healing.received", "healing.received.multiplier", "healing.received.ceiling"].includes(domain))
        return ["@magical", ...own];
    return ["dc", "defense", "resources", "movement", "speed", "spells", "breath", "carrying", "perceived", "passive", "healing", "temporaryHealth", "fall", "castingLevel", "concentration"].includes(family) ? own : Object.keys(WHILE_PREDICATES);
}
/** Those of a stored rule: seen on any of its domains (or an offer's tests). */
function whilesOf(kind, data) {
    const domains = [].concat((kind === "testOffer" ? data.tests : (data.domains ?? data.domain ?? data.selector)) ?? []);
    return Object.keys(WHILE_PREDICATES).filter(key => (domains.length ? domains : [""]).some(domain => readableWhiles(kind, domain).includes(key)));
}
const whileOf = (predicate) => (predicate ? (Object.entries(WHILE_PREDICATES)
    .find(([, known]) => JSON.stringify(known) === JSON.stringify(predicate))?.[0] ?? null) : null);
/** Keys a RuleElement keeps at its root; every other key is rule data. */
const ROOT_KEYS = new Set(["schemaVersion", "id", "slug", "type", "key", "rule", "label", "name", "predicate", "priority", "order",
    "enabled", "suppressed", "source", "metadata", "data"]);
function differs(submitted, model) {
    if (Array.isArray(model)) {
        const rows = rowsOf(submitted);
        return (rows.length !== model.length) || rows.some((row, index) => differs(row, model[index]));
    }
    if (submitted && (typeof submitted === "object")) {
        return Object.entries(submitted).some(([key, value]) => differs(value, model?.[key]));
    }
    return loose(submitted) !== loose(model);
}
const listText = (value) => (Array.isArray(value) ? value : (value == null ? [] : [value])).join(", ");
/** An `AttunementGroup`'s name or a control link as typed: "Storm Set" is `storm-set`. */
export const groupSlug = (text) => String(text ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const listOf = (text) => String(text ?? "").split(",").map(entry => entry.trim().toLowerCase()).filter(Boolean);
/** A number or formula as row text; null when only Advanced can show it. */
function amountText(value) {
    if (value == null)
        return "";
    if (typeof value === "number")
        return String(value);
    return formatFormula(value);
}
/** Predicates on an Action's tags an Unaffected or Allow row shows, by its field. */
const TAG_ROWS = { anyTags: "tagsAny", allTags: "tagsAll", notTags: "notTagsAny" };
/** An `actions` predicate as those fields; null when it asks for more, or for nothing. */
function tagFields(actions) {
    const keys = Object.keys(actions ?? {});
    if (!keys.length || keys.some(key => !Object.values(TAG_ROWS).includes(key) || !Array.isArray(actions[key])))
        return null;
    return Object.fromEntries(Object.entries(TAG_ROWS).map(([field, key]) => [field, listText(actions[key])]));
}
/** The rows whose rule may count only when the roller says so (`onlyWhen`), on checks, saves and Initiative (`asksWhen`). */
const SITUATIONAL_KINDS = ["bonus", "rollMode", "rollOutcome"];
/** The row for one stored RuleElement. */
function ruleToRow(rule, abilities) {
    const validation = validateRuleElementDefinition(rule);
    const normalized = validation.ruleElement ?? { data: {} };
    const data = normalized.data ?? {};
    // A Trigger with no moment or outcome its row knows (it runs its Item's own Action) stays read-only.
    const trigger = normalized.type === "Trigger" ? triggerToRow(rule, { abilities }) : null;
    const kind = ((normalized.type === "Trigger") && !trigger) ? "other" : KIND_OF_TYPE[normalized.type] ?? "other";
    const domains = [].concat(data.domains ?? data.domain ?? data.selector ?? []);
    const outcome = ((data.outcome === "critical-range") && (data.threshold == null)) ? "critical-widen" : String(data.outcome ?? "");
    const tool = ((kind === "proficiency") && (domains.length === 1) && domains[0].startsWith("tool.")) ? domains[0].slice("tool.".length) : null;
    // Slots for one `AttunementGroup` alone, the group typed beside it.
    const slotsFor = ((kind === "bonus") && (domains.length === 1) && domains[0].startsWith("attunement.max.")) ? domains[0].slice("attunement.max.".length) : null;
    const known = (tool !== null) || (slotsFor !== null) || ((domains.length === 1) && ruleDomains(kind, abilities, outcome).includes(domains[0]));
    const tags = ["unaffected", "allow"].includes(kind) ? tagFields(data.actions) : null;
    const capped = [].concat(data.resources ?? data.resource ?? []);
    const predicate = rule.predicate ?? null;
    const onlyCondition = predicate && (Object.keys(predicate).length === 1) && (typeof predicate.hasCondition === "string");
    const named = whileOf(predicate);
    const amount = amountText(data.valueExpression ?? data.expression ?? data.value);
    const maximum = amountText(data.maximum ?? data.max);
    // A Forbid of Actions by tag (`{tagsAny: [...]}`); any other predicate is Advanced's.
    const forbidTags = (data.actions && (Object.keys(data.actions).length === 1) && Array.isArray(data.actions.tagsAny))
        ? listText(data.actions.tagsAny) : null;
    return {
        kind,
        attunement: data.attunement ?? "",
        type: normalized.type ?? String(rule.type ?? ""),
        appliesTo: (tool !== null) ? "tool" : (slotsFor !== null) ? "attunement.max" : known ? domains[0] : "",
        slotsFor: slotsFor ?? "",
        appliesToText: known ? "" : domains.join(", "),
        amount: amount ?? "",
        amountReadOnly: amount === null,
        modifierType: data.modifierType ?? "untyped",
        mode: data.mode ?? (kind === "speed" ? "walk" : "advantage"),
        damageTypes: listText(data.damageTypes ?? data.types ?? data.damageType),
        from: listText(data.from),
        notFrom: listText(data.notFrom),
        level: data.level ?? "proficient", tool: tool ?? "",
        conditions: listText(data.conditions),
        distance: number(data.distance ?? data.value),
        hover: data.hover === true, speedExtend: data.extend === true, aloft: number(data.aloft) ?? "", safeDescent: data.safeDescent === true,
        sense: typeof data.sense === "string" ? data.sense : "darkvision",
        language: typeof data.language === "string" ? data.language : "common",
        range: number(data.range ?? data.value),
        senseAdd: data.add === true, senseExtend: data.extend === true,
        creature: creatureKey((kind === "unseen") ? data.by : data.of) ?? "", creatureReadOnly: creatureKey((kind === "unseen") ? data.by : data.of) === null,
        ...((kind === "compel") ? { compelMove: data.move ?? "", compelFeet: number(data.feet) ?? "", compelAttack: data.attack ?? "", compelForced: data.forced === true,
            compelAnchor: data.anchor?.condition ? "condition" : (data.anchor ?? ""), compelCondition: data.anchor?.condition ?? "" } : {}),
        resourceId: data.resourceId ?? data.resource ?? "",
        resourceLabel: data.label ?? "",
        maximum: maximum ?? "",
        maximumReadOnly: maximum === null,
        recovery: data.recovery ?? "none",
        // A number, or dice rolled once when its pool is first stored (`1d6 + 3`).
        current: amountText(data.current) ?? "",
        currentReadOnly: amountText(data.current) === null,
        emptiesAtTurnStart: data.emptiesAtTurnStart === true,
        refillsEachRound: number(data.refillsAtInitiative) !== null,
        recharge: number(data.recharge) ?? "",
        regainShort: amountText(data.regain?.shortRest) ?? "",
        regainLong: amountText(data.regain?.longRest) ?? "",
        regainReadOnly: (amountText(data.regain?.shortRest) === null) || (amountText(data.regain?.longRest) === null),
        formula: formatFormula(data.expression ?? data.valueExpression) ?? "",
        damageType: typeof data.damageType === "string" ? data.damageType : "",
        oncePerTurn: data.once === "turn",
        lessDamage: data.subtract === true,
        damageMinimum: number(data.minimum) ?? "",
        naturalRoll: number(data.natural) ?? "",
        forbidTags: forbidTags ?? "",
        forbidReadOnly: (kind === "forbid") && (forbidTags === null),
        bright: number(data.bright ?? 0),
        dim: number(data.dim ?? data.bright ?? 0),
        angle: number(data.angle) ?? "",
        sunlight: data.sunlight === true,
        lightReadOnly: (kind === "light") && [data.bright, data.dim].some(radius => (radius != null) && (number(radius) === null)),
        caps: Object.fromEntries(CAP_RESOURCES.map(id => [id, capped.includes(id)])),
        capOther: capped.filter(id => !CAP_RESOURCES.includes(id)).join(", "),
        ...(kind === "cap" ? { maximum: maximum || (maximum === null ? "" : "0") } : {}),
        armorKind: data.minimum === true ? "minimum" : (data.armor === true ? "armor" : "unarmored"),
        outcome,
        outcomeReadOnly: (kind === "rollOutcome") && !ROLL_OUTCOMES[outcome],
        outcomeNumber: number(data[ROLL_OUTCOMES[outcome]?.number ?? ""]) ?? "",
        force: data.force === true,
        fromTypes: listText(data.fromTypes),
        onlyCritical: data.critical === true,
        onlyWhen: typeof data.onlyWhen === "string" ? data.onlyWhen : "",
        asksWhen: SITUATIONAL_KINDS.includes(kind) && domains.length > 0 && domains.every(domain => SITUATIONAL_DOMAINS.test(domain)),
        anyTags: tags?.anyTags ?? "", allTags: tags?.allTags ?? "", notTags: tags?.notTags ?? "",
        tagsReadOnly: ["unaffected", "allow"].includes(kind) && (tags === null),
        lifts: typeof data.lifts === "string" ? data.lifts : "",
        radius: number(data.radius),
        ability: typeof data.ability === "string" ? data.ability : "",
        scoreMode: data.mode ?? "add",
        scoreValue: number(data.value),
        scoreMaximum: number(data.maximum) ?? "",
        affects: data.affects ?? "allies", only: auraOnly(data.eligible) ?? "", onlyReadOnly: auraOnly(data.eligible) === null,
        rules: kind === "aura" ? (Array.isArray(data.ruleElements) ? data.ruleElements : []).map((nested) => ruleToRow(nested, abilities)) : [],
        creatureType: typeof data.creatureType === "string" ? data.creatureType : "", creatureSubtype: typeof data.subtype === "string" ? data.subtype : "",
        creatureTypeAdds: data.mode === "add",
        ...(kind === "attunement" ? { attuneLabel: String(data.label ?? ""), attuneClasses: listText(data.classes), attuneSpecies: listText(data.species),
            attuneSpellcaster: data.spellcaster === true, attuneAbility: String(data.ability ?? ""), attuneScore: number(data.score) ?? "", attuneRequires: Boolean(data.requires) } : {}),
        ...(kind === "attunementGroup" ? { attuneGroup: String(data.group ?? ""), groupMode: data.shares ? "shares" : data.single ? "single" : "" } : {}),
        ...(kind === "unremovable" ? { freedBy: listText(data.tags) } : {}),
        ...(kind === "controlCreature" ? { controlLink: String(data.link ?? "") } : {}),
        ...(kind === "companionLimit" ? { limitChallenge: amountText(data.challenge) ?? "", limitReadOnly: amountText(data.challenge) === null,
            limitTypes: listText(data.creatureTypes), limitSize: number(data.sizeAbove) ?? "", limitFree: number(data.levels?.free) ?? "", limitPer: number(data.levels?.per) ?? "" } : {}),
        while: onlyCondition ? predicate.hasCondition : (named ?? ""),
        whileReadOnly: Boolean(predicate) && !onlyCondition && !named,
        whiles: whilesOf(kind, data),
        ...(kind === "testOffer" ? offerFields(data) : {}),
        ...trigger
    };
}
/** The rows for a stored list of RuleElements. */
export function rulesToRows(ruleElements, { abilities = [] } = {}) {
    return (Array.isArray(ruleElements) ? ruleElements : []).map(rule => ruleToRow(rule, abilities ?? []));
}
/** The rule data each row kind shows (aliases included); `label` and `details` change nothing a row could. */
const ROW_DATA = {
    bonus: ["domains", "domain", "selector", "value", "valueExpression", "expression", "modifierType", "type", "onlyWhen"],
    rollMode: ["domains", "domain", "selector", "mode", "onlyWhen"],
    resistance: ["damageTypes", "types", "damageType", "from", "notFrom"],
    immunity: ["damageTypes", "types", "damageType", "from", "notFrom"],
    vulnerability: ["damageTypes", "types", "damageType", "from", "notFrom"],
    proficiency: ["domains", "domain", "level"],
    conditionImmunity: ["conditions"],
    reveal: ["details"],
    speed: ["mode", "movementMode", "distance", "value", "hover", "extend", "aloft", "safeDescent"],
    sense: ["sense", "range", "value", "add", "extend", "of"],
    language: ["language", "range"],
    resource: ["resourceId", "resource", "label", "maximum", "max", "recovery", "current", "emptiesAtTurnStart", "refillsAtInitiative", "recharge", "regain"],
    extraDamage: ["domains", "domain", "selector", "expression", "valueExpression", "damageType", "once", "subtract", "minimum", "natural"],
    abilityScore: ["ability", "mode", "value", "maximum"],
    forbid: ["actions", "reason"],
    light: ["bright", "dim", "angle", "sunlight"],
    cap: ["resources", "resource", "maximum", "max"],
    armorClass: ["value", "valueExpression", "armor", "minimum"],
    rollOutcome: ["domains", "domain", "outcome", "threshold", "widen", "dice", "damageTypes", "force", "fromTypes", "critical", "onlyWhen"],
    unaffected: ["actions"],
    allow: ["actions", "lifts"],
    aura: ["radius", "affects", "eligible", "ruleElements"],
    testOffer: ["tests", "faces", "number", "add", "addAbility", "reroll", "setNatural", "succeed", "before", "pool", "amount", "spend", "reaction", "range",
        "side", "anyResult"],
    attunement: ["label", "classes", "species", "spellcaster", "ability", "score"],
    creatureType: ["creatureType", "subtype", "mode"],
    attunementGroup: ["group", "shares", "single"],
    unremovable: ["tags"],
    unseen: ["by"],
    compel: ["move", "feet", "attack", "anchor", "forced"],
    controlCreature: ["link"],
    companionLimit: ["challenge", "creatureTypes", "sizeAbove", "levels"]
};
/**
 * What of a list of RuleElements the rule rows cannot show or edit, as `<Type>` (a type with no row) or
 * `<Type>.<part>` (its domains, amount, maximum, a condition other than "while", or a data key no row field writes).
 * Empty when the rows can rebuild every rule (the homebrew census, homebrew-content-builder.md).
 */
export function ruleGaps(ruleElements, { abilities = [] } = {}) {
    const gaps = new Set();
    const visit = (rules) => {
        for (const rule of (Array.isArray(rules) ? rules : [])) {
            const row = ruleToRow(rule, abilities ?? []);
            const name = String(row.type || rule?.type || "rule");
            if (row.kind === "other") {
                gaps.add(name);
                continue;
            }
            if (row.kind === "trigger") {
                for (const gap of triggerGaps(rule, { abilities }))
                    gaps.add(`${name}.${gap}`);
                continue;
            }
            if (row.appliesToText && !row.outcomeReadOnly)
                gaps.add(`${name}.domains`);
            if (row.amountReadOnly && ["bonus", "extraDamage", "armorClass"].includes(row.kind))
                gaps.add(`${name}.amount`);
            if (["resource", "cap"].includes(row.kind) && row.maximumReadOnly)
                gaps.add(`${name}.maximum`);
            if (row.onlyReadOnly)
                gaps.add(`${name}.eligible`);
            if (row.limitReadOnly)
                gaps.add(`${name}.challenge`);
            if (row.lightReadOnly)
                gaps.add(`${name}.amount`);
            if (row.outcomeReadOnly)
                gaps.add(`${name}.outcome`);
            if (row.tagsReadOnly)
                gaps.add(`${name}.actions`);
            if (row.kind === "resource") {
                if (row.regainReadOnly)
                    gaps.add(`${name}.regain`);
                if (row.currentReadOnly)
                    gaps.add(`${name}.current`);
            }
            if (row.whileReadOnly)
                gaps.add(`${name}.predicate`);
            if (row.offerAmountReadOnly)
                gaps.add(`${name}.amount`);
            // Its Reaction only on others' rolls.
            if ((row.kind === "testOffer") && (rule.data?.reaction === "others"))
                gaps.add(`${name}.reaction`);
            // A choice of both modes is a list, which its row's one choice does not hold.
            if ((row.kind === "testOffer") && Array.isArray(rule.data?.before))
                gaps.add(`${name}.before`);
            if ((row.kind === "testOffer") && (typeof rule.data?.setNatural === "object"))
                gaps.add(`${name}.setNatural`);
            if (row.creatureReadOnly)
                gaps.add(`${name}.${(row.kind === "unseen") ? "by" : "of"}`);
            if (row.forbidReadOnly)
                gaps.add(`${name}.actions`);
            const data = { ...Object.fromEntries(Object.entries(rule).filter(([key]) => !ROOT_KEYS.has(key))), ...(rule.data ?? {}) };
            const shown = [...ROW_DATA[row.kind], ...((row.kind === "rollOutcome") ? [ROLL_OUTCOMES[row.outcome]?.number ?? ""] : [])];
            for (const key of Object.keys(data))
                if (!shown.includes(key) && !["label", "attunement"].includes(key))
                    gaps.add(`${name}.${key}`);
            if (row.kind === "aura")
                visit(rule.data?.ruleElements);
        }
    };
    visit(ruleElements);
    return [...gaps].sort();
}
/** A valid RuleElement of `kind`, with `id`. */
export function defaultRule(kind, id) {
    const rule = (data) => ({ schemaVersion: 1, id, type: TYPE_OF_KIND[kind], data });
    switch (kind) {
        case "rollMode": return rule({ domains: ["attack"], mode: "advantage" });
        case "resistance": return rule({ damageTypes: ["fire"] });
        case "immunity": return rule({ damageTypes: ["poison"] });
        case "vulnerability": return rule({ damageTypes: ["bludgeoning"] });
        case "proficiency": return rule({ domains: ["check.stealth"], level: "proficient" });
        case "conditionImmunity": return rule({ conditions: ["charmed"] });
        case "reveal": return rule({ details: ["defenses"] });
        case "speed": return rule({ mode: "fly", distance: 30 });
        case "sense": return rule({ sense: "darkvision", range: 60 });
        case "language": return rule({ language: "common" });
        case "resource": return rule({ resourceId: "points", label: "Points", maximum: 1, recovery: "longRest" });
        case "extraDamage": return rule({ domains: ["damage.melee"], expression: { type: "dice", number: 1, faces: 6 }, damageType: "fire", once: "turn" });
        case "abilityScore": return rule({ ability: "might", mode: "upgrade", value: 19 });
        case "forbid": return rule({ actions: { tagsAny: ["spell"] } });
        case "light": return rule({ bright: 20, dim: 40 });
        case "cap": return rule({ resources: ["movement"], maximum: 0 });
        case "armorClass": return rule({ value: { type: "add", terms: [{ type: "constant", value: 13 }, { type: "ability-modifier", ability: "agility" }] } });
        case "rollOutcome": return rule({ domains: ["attack.weapon"], ...outcomeData("critical-range") });
        case "unaffected": return rule({ actions: { tagsAny: ["spell"] } });
        case "allow": return rule({ lifts: "transformed", actions: { tagsAny: ["spell"] } });
        case "trigger": return rule(defaultTriggerData(id));
        case "testOffer": return rule({ tests: ["save"], pool: "points", add: 1 });
        case "creatureType": return rule({ creatureType: "undead" });
        case "attunementGroup": return rule({ group: "set", shares: true });
        case "unremovable": return rule({ tags: ["curse"] });
        case "unseen": return rule({ by: clone(CREATURE_PREDICATES.undead) });
        case "compel": return rule({ attack: "nearest", forced: true });
        case "controlCreature": return rule({ link: "guardian" });
        case "companionLimit": return rule({ challenge: 1, creatureTypes: ["beast"] });
        case "attunement": return rule({ label: "a spellcaster", spellcaster: true });
        case "aura": return rule({ radius: 10, affects: "allies", ruleElements: [defaultRule("bonus", `${id}-1`)] });
        default: return { schemaVersion: 1, id, type: "Modifier", data: { domains: ["defense.ac"], value: 1, modifierType: "untyped" } };
    }
}
/** A new `RollOutcome`'s own data: its outcome, its first number and, where it needs one, a damage type. */
function outcomeData(outcome) {
    const { number: key, initial, types } = ROLL_OUTCOMES[outcome];
    return { outcome: outcome === "critical-widen" ? "critical-range" : outcome, ...((key && initial) ? { [key]: initial } : {}),
        ...(((types === true) && !key) ? { damageTypes: ["fire"] } : {}) };
}
/** A row's number, damage types and Critical Hit choices are for damage or attacks: healing and rests have none of them. */
export const onHealing = (domain) => /^healing(\.|$)/.test(domain);
/** Fold one submitted row into its stored rule. */
function writeRule(stored, row, model, field, errors, options, index, siblings) {
    const changed = (key) => (row[key] !== undefined) && (!model || differs(row[key], model[key]));
    if (!stored || !model || changed("kind")) {
        const id = stored?.id ?? nextRowId(siblings, "rule");
        const fresh = defaultRule(String(row.kind || "bonus"), id);
        // A Trigger's condition is part of its data: the engine reads none at its root.
        if (fresh.type === "Trigger")
            return { ...fresh, data: defaultTriggerData(id, { label: options.label ?? null,
                    condition: model?.whileReadOnly ? "" : String(model?.while ?? "") }) };
        if (stored?.predicate && (row.kind !== "attunement"))
            fresh.predicate = clone(stored.predicate);
        return fresh;
    }
    if (model.kind === "other")
        return stored;
    if (model.kind === "trigger")
        return writeTrigger(stored, row, model, `${field}.${index}`, errors, options);
    const rule = clone(stored);
    rule.data = { ...(rule.data ?? {}) };
    // Rule data may also sit at the rule's root, where it wins; a written key lives in `data` only.
    const set = (key, value) => {
        if (!ROOT_KEYS.has(key))
            delete rule[key];
        if (value === undefined)
            delete rule.data[key];
        else
            rule.data[key] = value;
    };
    const formula = (key, dice) => {
        const result = parseFormula(String(row[key] ?? ""), { dice, abilities: options.abilities ?? null });
        if (!result.ok) {
            errors.push({ field: `${field}.${index}.${key}`, key: result.key, data: result.data });
            return undefined;
        }
        return result.expression;
    };
    if (changed("while") && !model.whileReadOnly) {
        if (WHILE_PREDICATES[row.while])
            rule.predicate = clone(WHILE_PREDICATES[row.while]);
        else if (row.while)
            rule.predicate = { hasCondition: String(row.while) };
        else
            delete rule.predicate;
    }
    if (changed("appliesTo") && row.appliesTo) {
        set("domain", undefined);
        set("selector", undefined);
        set("domains", [String(row.appliesTo)]);
    }
    switch (model.kind) {
        case "bonus":
            if (changed("slotsFor") && (String(row.appliesTo ?? model.appliesTo) === "attunement.max")) {
                set("domains", [["attunement.max", groupSlug(row.slotsFor)].filter(Boolean).join(".")]);
            }
            if (changed("amount")) {
                const expression = formula("amount", false);
                if (expression) {
                    set("expression", undefined);
                    if (expression.type === "constant") {
                        set("value", expression.value);
                        set("valueExpression", undefined);
                    }
                    else {
                        set("valueExpression", expression);
                        set("value", undefined);
                    }
                }
            }
            if (changed("modifierType")) {
                delete rule.data.type;
                rule.data.modifierType = row.modifierType || "untyped";
            }
            break;
        case "rollMode":
            if (changed("mode"))
                set("mode", row.mode === "disadvantage" ? "disadvantage" : "advantage");
            break;
        case "conditionImmunity":
            if (changed("conditions"))
                set("conditions", listOf(row.conditions));
            break;
        case "resistance":
        case "immunity":
        case "vulnerability":
            if (changed("damageTypes")) {
                set("types", undefined);
                set("damageType", undefined);
                set("damageTypes", listOf(row.damageTypes));
            }
            for (const key of ["from", "notFrom"])
                if (changed(key))
                    set(key, listOf(row[key]).length ? listOf(row[key]) : undefined);
            break;
        case "proficiency":
            if (changed("tool") || (changed("appliesTo") && (row.appliesTo === "tool"))) {
                set("domains", [`tool.${String(row.tool ?? model.tool).trim().toLowerCase() || "tool"}`]);
            }
            if (changed("level"))
                set("level", PROFICIENCY_ROW_LEVELS.includes(row.level) ? row.level : "proficient");
            break;
        case "language":
            if (changed("language"))
                set("language", row.language || "common");
            // Telepathy's range; none for a language spoken in the ordinary way.
            if (changed("range"))
                set("range", (number(row.range) ?? 0) > 0 ? number(row.range) : undefined);
            break;
        case "sense":
            if (changed("sense"))
                set("sense", row.sense || "darkvision");
            if (changed("senseAdd"))
                set("add", row.senseAdd ? true : undefined);
            if (changed("senseExtend"))
                set("extend", row.senseExtend ? true : undefined);
            // The two exclude each other: the one just ticked stays.
            if (changed("senseExtend") && row.senseExtend)
                set("add", undefined);
            else if (changed("senseAdd") && row.senseAdd)
                set("extend", undefined);
            if (changed("creature") && !model.creatureReadOnly)
                set("of", row.creature ? clone(CREATURE_PREDICATES[row.creature]) : undefined);
            // Only some senses notice some creatures alone, and then neither adds to another.
            if (!LIMITED_SENSES.includes(rule.data.sense))
                set("of", undefined);
            if (rule.data.of)
                for (const key of ["add", "extend"])
                    set(key, undefined);
            if (changed("range")) {
                set("value", undefined);
                set("range", Math.max(0, number(row.range) ?? 0));
            }
            break;
        case "speed":
            if (changed("mode")) {
                set("movementMode", undefined);
                set("mode", row.mode || "walk");
            }
            if (changed("distance")) {
                set("value", undefined);
                set("distance", Math.max(0, number(row.distance) ?? 0));
            }
            if (changed("hover"))
                set("hover", row.hover ? true : undefined);
            // Both of a flying Speed alone: what holds a creature up, and how it comes down as that ends.
            if (changed("aloft") || changed("mode"))
                set("aloft", (((number(row.aloft ?? model.aloft)) ?? 0) > 0) && (rule.data.mode === "fly") ? number(row.aloft ?? model.aloft) : undefined);
            if (changed("safeDescent") || changed("mode"))
                set("safeDescent", ((row.safeDescent ?? model.safeDescent) && (rule.data.mode === "fly")) ? true : undefined);
            // Every creature walks: a longer walking Speed is a bonus.
            if (changed("speedExtend") || changed("mode"))
                set("extend", ((row.speedExtend ?? model.speedExtend) && ((rule.data.mode ?? "walk") !== "walk")) ? true : undefined);
            break;
        case "resource":
            if (changed("resourceId")) {
                set("resource", undefined);
                set("resourceId", String(row.resourceId ?? "").trim() || "points");
            }
            if (changed("resourceLabel"))
                set("label", String(row.resourceLabel ?? "").trim() || undefined);
            if (changed("maximum")) {
                const expression = formula("maximum", false);
                if (expression) {
                    set("max", undefined);
                    set("maximum", expression.type === "constant" ? expression.value : expression);
                }
            }
            if (changed("recovery"))
                set("recovery", row.recovery || "none");
            // Starts at (Extra Attack's pool starts empty), emptied each turn (Multiattack's), Recharge 5-6, a partial regain.
            if (changed("current") && !model.currentReadOnly) {
                const expression = String(row.current ?? "").trim() ? formula("current", true) : null;
                if (expression !== undefined)
                    set("current", expression ? (expression.type === "constant" ? expression.value : expression) : undefined);
            }
            if (changed("emptiesAtTurnStart"))
                set("emptiesAtTurnStart", row.emptiesAtTurnStart ? true : undefined);
            // At the top of the round, before anyone (Lair Actions; combat.mjs), whatever the count.
            if (changed("refillsEachRound"))
                set("refillsAtInitiative", row.refillsEachRound ? 100 : undefined);
            if (changed("recharge")) {
                const recharge = Math.trunc(number(row.recharge) ?? 0);
                set("recharge", (recharge >= 2) && (recharge <= 6) ? recharge : undefined);
            }
            for (const [key, rest] of [["regainShort", "shortRest"], ["regainLong", "longRest"]]) {
                if (!changed(key) || model.regainReadOnly)
                    continue;
                const regain = { ...(rule.data.regain ?? {}) };
                if (!String(row[key] ?? "").trim())
                    delete regain[rest];
                else {
                    const expression = formula(key, true);
                    if (!expression)
                        continue;
                    regain[rest] = expression.type === "constant" ? expression.value : expression;
                }
                set("regain", Object.keys(regain).length ? regain : undefined);
                // A new pool recovers fully on a Long Rest, which would leave the amount unread.
                if ((regain[rest] !== undefined) && (model.recovery === rest) && !changed("recovery"))
                    set("recovery", "none");
            }
            break;
        case "extraDamage":
            if (changed("formula")) {
                const expression = formula("formula", true);
                if (expression) {
                    set("valueExpression", undefined);
                    set("expression", expression);
                }
            }
            if (changed("damageType"))
                set("damageType", String(row.damageType ?? "").trim().toLowerCase() || "untyped");
            if (changed("oncePerTurn"))
                set("once", row.oncePerTurn ? "turn" : undefined);
            if (changed("lessDamage"))
                set("subtract", row.lessDamage ? true : undefined);
            // The least it leaves (Cutting Words-like reductions: "minimum 1"); only read with less damage.
            if (changed("damageMinimum"))
                set("minimum", Number(row.damageMinimum) > 0 ? Math.trunc(Number(row.damageMinimum)) : undefined);
            // Only when the attack's d20 shows at least this ("roll a 20"); blank is any roll. A bad entry keeps the stored gate,
            // so a typo never turns it into extra damage on every hit.
            if (changed("naturalRoll")) {
                const text = String(row.naturalRoll ?? "").trim();
                const natural = Number(text);
                if (!text)
                    set("natural", undefined);
                else if (Number.isInteger(natural) && (natural >= 1) && (natural <= 20))
                    set("natural", natural);
                else
                    errors.push({ field: `${field}.${index}.naturalRoll`, key: "D20Range", data: {} });
            }
            break;
        case "forbid":
            // Actions with any of these tags (`spell`, `spell:leveled`, `attack`, `component:verbal`, `cost:bonus-action`).
            if (changed("forbidTags") && !model.forbidReadOnly && listOf(row.forbidTags).length)
                set("actions", { tagsAny: listOf(row.forbidTags) });
            break;
        case "light":
            if (model.lightReadOnly)
                break;
            if (changed("bright") || changed("dim")) {
                const bright = Math.max(0, number(row.bright ?? model.bright) ?? 0);
                set("bright", bright);
                // Dim Light is counted from the creature, so it reaches at least as far.
                set("dim", Math.max(bright, number(row.dim ?? model.dim) ?? 0));
            }
            if (changed("sunlight"))
                set("sunlight", row.sunlight ? true : undefined);
            if (changed("angle"))
                set("angle", ((number(row.angle) ?? 0) > 0) && (number(row.angle) < 360) ? number(row.angle) : undefined);
            break;
        case "cap": {
            if (changed("caps") || changed("capOther")) {
                const caps = { ...model.caps, ...(row.caps ?? {}) };
                // A pool's id keeps its case, as the pool's own row writes it.
                const others = String(row.capOther ?? model.capOther).split(",").map(id => id.trim()).filter(Boolean);
                const resources = [...CAP_RESOURCES.filter(id => caps[id]), ...others];
                // None ticked keeps what it holds down: a ceiling on nothing is no rule.
                if (resources.length) {
                    set("resource", undefined);
                    set("resources", resources);
                }
            }
            if (changed("maximum") && !model.maximumReadOnly) {
                const expression = formula("maximum", false);
                if (expression) {
                    set("max", undefined);
                    set("maximum", expression.type === "constant" ? expression.value : expression);
                }
            }
            break;
        }
        case "armorClass":
            if (changed("amount") && !model.amountReadOnly) {
                const expression = formula("amount", false);
                if (expression) {
                    set("valueExpression", undefined);
                    set("value", expression.type === "constant" ? expression.value : expression);
                }
            }
            if (changed("armorKind")) {
                set("armor", row.armorKind === "armor" ? true : undefined);
                set("minimum", row.armorKind === "minimum" ? true : undefined);
            }
            break;
        case "rollOutcome": {
            if (model.outcomeReadOnly)
                break;
            if (changed("outcome") && ROLL_OUTCOMES[row.outcome]) {
                // Another outcome starts from its own data; what it applies to stays where the new one is read there too.
                for (const key of ["threshold", "widen", "dice", "count", "margin", "once", "damageTypes", "force", "fromTypes", "critical"])
                    set(key, undefined);
                for (const [key, value] of Object.entries(outcomeData(row.outcome)))
                    set(key, value);
                const allowed = ruleDomains("rollOutcome", options.abilities ?? [], row.outcome);
                const kept = [].concat(rule.data.domains ?? rule.domains ?? []).filter(domain => allowed.includes(domain));
                set("domains", kept.length ? kept : [allowed[0]]);
                break;
            }
            const { number: key, min, max, types, optional, fromTypes, critical } = ROLL_OUTCOMES[model.outcome];
            if (key && (model.outcome === "maximum") && onHealing(String(row.appliesTo ?? model.appliesTo))) {
                for (const own of [key, "damageTypes"])
                    set(own, undefined);
                break;
            }
            if (fromTypes && changed("fromTypes"))
                set("fromTypes", String(row.fromTypes ?? "").trim() ? listOf(row.fromTypes) : undefined);
            if (critical && changed("onlyCritical"))
                set("critical", row.onlyCritical ? true : undefined);
            if (key && optional && changed("outcomeNumber") && !String(row.outcomeNumber ?? "").trim())
                set(key, undefined);
            else if (key && changed("outcomeNumber")) {
                const value = number(row.outcomeNumber);
                if (Number.isInteger(value) && (value >= min) && (value <= max))
                    set(key, value);
                else
                    errors.push({ field: `${field}.${index}.outcomeNumber`, key: "WholeNumber", data: { min: String(min), max: String(max) } });
            }
            if (types && changed("damageTypes")) {
                const listed = listOf(row.damageTypes);
                set("damageTypes", ((types === "optional") && !listed.length) ? undefined : listed);
            }
            if ((model.outcome === "damage-types") && changed("force"))
                set("force", row.force ? true : undefined);
            break;
        }
        case "unaffected":
        case "allow":
            if (changed("lifts") && String(row.lifts ?? "").trim())
                set("lifts", String(row.lifts).trim());
            if (!model.tagsReadOnly && Object.keys(TAG_ROWS).some(changed)) {
                const actions = Object.fromEntries(Object.entries(TAG_ROWS).map(([name, key]) => [key, listOf(row[name] ?? model[name])])
                    .filter(([, list]) => list.length));
                // No tags at all would be every Action.
                if (Object.keys(actions).length)
                    set("actions", actions);
            }
            break;
        case "abilityScore":
            if (changed("ability") && row.ability)
                set("ability", String(row.ability));
            if (changed("scoreMode"))
                set("mode", ["add", "upgrade", "downgrade", "override"].includes(row.scoreMode) ? row.scoreMode : "add");
            if (changed("scoreValue"))
                set("value", Math.trunc(number(row.scoreValue) ?? 0));
            if (changed("scoreMaximum"))
                set("maximum", number(row.scoreMaximum) ?? undefined);
            break;
        case "testOffer": {
            const tests = OFFER_TESTS.filter(([, key]) => (row[key] ?? model[key])).map(([test]) => test);
            if (OFFER_TESTS.some(([, key]) => changed(key)) && tests.length)
                set("tests", tests);
            const change = String(row.offerChange ?? model.offerChange);
            const adds = change === "add";
            if (changed("offerChange") && OFFER_CHANGES.includes(change)) {
                for (const key of ["faces", "number", "add", "addAbility", "reroll", "setNatural", "succeed", "fail", "forceHit", "uncritical", "before"])
                    set(key, undefined);
                if (OFFERS_BEFORE.includes(change))
                    set("before", change);
                else
                    set(change, (adds) ? 1 : (change === "setNatural") ? 20 : true);
                // Only what adds something counts uses, and an attack never succeeds instead.
                if (!adds)
                    set("spend", undefined);
                const sides = offerSides(change);
                if (!sides.includes(rule.data.side ?? ""))
                    set("side", sides[0] || undefined);
            }
            else if (adds && changed("offerAmount") && !model.offerAmountReadOnly) {
                const expression = formula("offerAmount", true);
                // Dice, a number, or a sum of both ("1d8 + 2"): the offer's own `faces` and `add`.
                const terms = (expression?.type === "add") ? expression.terms : expression ? [expression] : [];
                const dice = terms.find(term => term.type === "dice");
                const others = terms.filter(term => term !== dice);
                const flat = !dice ? expression : (others.length > 1) ? { type: "add", terms: others } : others[0];
                // The offer rolls a fixed number of dice (rule-elements.mjs), never a worked-out one.
                if (expression && ((dice && (typeof dice.number !== "number")) || JSON.stringify(flat ?? "").includes('"dice"'))) {
                    errors.push({ field: `${field}.${index}.offerAmount`, key: "DiceOnly", data: {} });
                }
                else if (expression) {
                    for (const key of ["faces", "number", "add", "addAbility"])
                        set(key, undefined);
                    if (dice) {
                        set("faces", dice.faces);
                        if (Number(dice.number) > 1)
                            set("number", dice.number);
                    }
                    if (flat)
                        set("add", flat.type === "constant" ? flat.value : flat);
                }
            }
            else if ((change === "setNatural") && changed("offerNatural")) {
                const natural = Number(row.offerNatural);
                if (Number.isInteger(natural) && (natural >= 1) && (natural <= 20))
                    set("setNatural", natural);
                else
                    errors.push({ field: `${field}.${index}.offerNatural`, key: "D20Needed", data: {} });
            }
            if (change === "succeed") {
                const kept = [].concat(rule.data.tests ?? []).filter(test => test !== "attack");
                if (changed("offerChange") || (kept.length !== rule.data.tests?.length))
                    set("tests", kept.length ? kept : ["save"]);
            }
            if (changed("offerPool"))
                set("pool", String(row.offerPool ?? "").trim() || undefined);
            if (changed("offerUses"))
                set("amount", Math.max(1, Math.trunc(number(row.offerUses) ?? 1)));
            if (changed("offerReaction"))
                set("reaction", row.offerReaction ? true : undefined);
            if (changed("offerRange"))
                set("range", (number(row.offerRange) ?? 0) > 0 ? number(row.offerRange) : undefined);
            if (changed("offerSide") && offerSides(change).includes(row.offerSide))
                set("side", row.offerSide || undefined);
            if (changed("offerAnyResult"))
                set("anyResult", row.offerAnyResult ? true : undefined);
            if (adds && (changed("offerSpendMax") || changed("offerSpendPer"))) {
                const max = Math.min(20, Math.trunc(number(row.offerSpendMax ?? model.offerSpendMax) ?? 0));
                const per = Math.trunc(number(row.offerSpendPer ?? model.offerSpendPer) ?? 1);
                set("spend", (max >= 1) ? { max, ...(per > 1 ? { per } : {}) } : undefined);
            }
            // A choice of how many uses needs a pool to take them from.
            if (!rule.data.pool)
                set("spend", undefined);
            break;
        }
        case "creatureType":
            if (changed("creatureType") && row.creatureType)
                set("creatureType", String(row.creatureType));
            if (changed("creatureSubtype"))
                set("subtype", String(row.creatureSubtype).trim().toLowerCase() || undefined);
            if (changed("creatureTypeAdds"))
                set("mode", row.creatureTypeAdds ? "add" : undefined);
            break;
        case "attunementGroup":
            // Its group can't be empty: a cleared field keeps it.
            if (changed("attuneGroup") && groupSlug(row.attuneGroup))
                set("group", groupSlug(row.attuneGroup));
            if (changed("groupMode"))
                for (const mode of ["shares", "single"])
                    set(mode, (row.groupMode === mode) ? true : undefined);
            break;
        case "unseen":
            if (changed("creature") && row.creature)
                set("by", clone(CREATURE_PREDICATES[row.creature]));
            break;
        case "compel": {
            const fields = ["compelMove", "compelFeet", "compelAttack", "compelAnchor", "compelCondition", "compelForced"];
            if (!fields.some(changed))
                break;
            // Written whole, so what no longer goes with its move or attack is never left behind.
            const now = Object.fromEntries(fields.map(key => [key, row[key] ?? model[key]]));
            const move = String(now.compelMove || ""), attack = String(now.compelAttack || (move ? "" : "nearest"));
            const condition = String(now.compelCondition ?? "").trim();
            const anchor = (now.compelAnchor === "condition") ? { condition: condition || "charmed" } : now.compelAnchor;
            set("move", move || undefined);
            set("feet", ["within", "outside"].includes(move) ? Math.max(number(now.compelFeet) ?? 0, 0) || 30 : undefined);
            set("attack", attack || undefined);
            set("anchor", (anchor && ((move && (move !== "random")) || (attack === "anchor"))) ? anchor : undefined);
            // What is random is only ever forced.
            set("forced", (now.compelForced || [move, attack].includes("random")) ? true : undefined);
            break;
        }
        case "unremovable":
            if (changed("freedBy"))
                set("tags", listOf(row.freedBy).length ? listOf(row.freedBy) : undefined);
            break;
        case "controlCreature":
            if (changed("controlLink") && groupSlug(row.controlLink))
                set("link", groupSlug(row.controlLink));
            break;
        case "companionLimit": {
            if (changed("limitChallenge") && !model.limitReadOnly) {
                const expression = formula("limitChallenge", false);
                if (expression)
                    set("challenge", expression.type === "constant" ? expression.value : expression);
            }
            if (changed("limitTypes"))
                set("creatureTypes", listOf(row.limitTypes).length ? listOf(row.limitTypes) : undefined);
            if (changed("limitSize"))
                set("sizeAbove", (number(row.limitSize) === null) ? undefined : Math.trunc(number(row.limitSize)));
            if (changed("limitFree") || changed("limitPer")) {
                const free = number(row.limitFree ?? model.limitFree), per = number(row.limitPer ?? model.limitPer);
                // Both empty: the limit says nothing of levels. One alone starts the other at the usual (no free one, a quarter each).
                set("levels", ((free === null) && (per === null)) ? undefined : { free: Math.max(0, Math.trunc(free ?? 0)), per: ((per ?? 0) > 0) ? per : 0.25 });
            }
            break;
        }
        case "attunement": {
            // Its words can't be empty: a cleared field keeps them.
            if (changed("attuneLabel") && String(row.attuneLabel).trim())
                set("label", String(row.attuneLabel).trim().slice(0, 80));
            for (const [key, name] of [["attuneClasses", "classes"], ["attuneSpecies", "species"]]) {
                if (changed(key))
                    set(name, listOf(row[key]).length ? listOf(row[key]) : undefined);
            }
            if (changed("attuneSpellcaster"))
                set("spellcaster", row.attuneSpellcaster ? true : undefined);
            if (changed("attuneAbility") || changed("attuneScore")) {
                const ability = String(row.attuneAbility ?? model.attuneAbility), score = Math.trunc(number(row.attuneScore ?? model.attuneScore) ?? 0);
                set("ability", ability || undefined);
                // An ability with no score yet starts at 13, so the pair is never half written.
                set("score", ability ? (score > 0 ? score : 13) : undefined);
            }
            break;
        }
        case "aura":
            if (changed("radius"))
                set("radius", Math.max(5, number(row.radius) ?? 10));
            if (changed("affects"))
                set("affects", ["allies", "enemies", "all"].includes(row.affects) ? row.affects : "allies");
            if (changed("only") && !model.onlyReadOnly)
                set("eligible", row.only ? clone(AURA_ONLY[row.only] ?? { hasCondition: String(row.only) }) : undefined);
            if ((row.rules !== undefined) && differs(row.rules, model.rules)) {
                const nested = foldRows(row.rules, rule.data.ruleElements ?? [], model.rules, `${field}.${index}.rules`, errors, options);
                rule.data.ruleElements = nested;
            }
            break;
    }
    if (SITUATIONAL_KINDS.includes(model.kind)) {
        if (changed("onlyWhen"))
            set("onlyWhen", String(row.onlyWhen).trim() || undefined);
        // What it applies to now asks no roller, and its field is gone with it.
        if (model.asksWhen && ![].concat(rule.data.domains ?? rule.domains ?? []).every(domain => SITUATIONAL_DOMAINS.test(domain))) {
            set("onlyWhen", undefined);
        }
    }
    return rule;
}
function foldRows(submitted, stored, model, field, errors, options) {
    // Rows by their posted index. A stored rule the form posted nothing for (one only Advanced can edit) is kept:
    // rules are removed with removeRule, never by a shorter form.
    const posted = (index) => (Array.isArray(submitted) ? submitted[index] : submitted?.[index]);
    const count = Math.max(stored.length, ...Object.keys(submitted ?? {}).filter(key => /^\d+$/.test(key)).map(key => Number(key) + 1));
    const written = [];
    for (let index = 0; index < count; index++) {
        const row = posted(index);
        const kept = stored[index];
        if (row) {
            const rule = writeRule(kept, row, model[index], field, errors, options, index, [...stored, ...written]);
            // When gear that needs attunement lets it count, whatever its kind.
            const attunement = (row.attunement ?? model[index]?.attunement) || null;
            if (attunement !== (rule.data?.attunement ?? null)) {
                const { attunement: _was, ...data } = rule.data ?? {};
                written.push({ ...rule, data: attunement ? { ...data, attunement } : data });
            }
            else
                written.push(rule);
        }
        else if (kept)
            written.push(kept);
    }
    return written;
}
/**
 * Fold submitted rows (`{0: {...}, 1: {...}}`) into `stored`. `field` names the form prefix errors are reported
 * under. Returns the stored list itself when nothing changed, and leaves it untouched when any text is unreadable.
 */
export function rowsToRules(submitted, stored, { field = "rules", ...options } = {}) {
    const list = Array.isArray(stored) ? stored : [];
    const model = rulesToRows(list, options);
    if ((submitted === undefined) || !differs(submitted, model))
        return { changed: false, ruleElements: list, errors: [] };
    const errors = [];
    const ruleElements = foldRows(submitted, list, model, field, errors, options);
    return errors.length ? { changed: false, ruleElements: list, errors } : { changed: true, ruleElements, errors };
}
/**
 * The list a path of indices points at: `[]` is the list itself, `[2]` the nested rules of its third rule (an aura), and
 * `[2, 0]` those of its third rule's first effect (a trigger).
 */
function nestedList(rules, path) {
    let list = rules;
    for (let at = 0; at < path.length; at++) {
        const rule = list[path[at]];
        if (!rule)
            return null;
        if (rule.type === "Trigger") {
            const effect = rule.data?.action?.effects?.[path[++at] ?? -1];
            if (!effect)
                return null;
            list = (effect.ruleElements ??= []);
            continue;
        }
        rule.data ??= {};
        rule.data.ruleElements ??= [];
        list = rule.data.ruleElements;
    }
    return list;
}
/** `rules` with a new default rule of `kind` in the list `path` points at. */
export function addRule(rules, kind, path = []) {
    const next = clone(Array.isArray(rules) ? rules : []);
    const list = nestedList(next, path);
    if (list)
        list.push(defaultRule(kind, nextRowId(list, path.length ? "aura-rule" : "rule")));
    return next;
}
/** `rules` without rule `index` of the list `path` points at. */
export function removeRule(rules, index, path = []) {
    const next = clone(Array.isArray(rules) ? rules : []);
    nestedList(next, path)?.splice(index, 1);
    return next;
}
/** Handlers that read nothing but their own data, so they can be tried while editing. */
const CONTEXT_FREE = new Set(["Modifier", "RollMode", "GrantResistance", "GrantImmunity", "GrantVulnerability", "ConditionImmunity",
    "Reveal", "Proficiency", "ExtraDamage", "Aura", "RollOutcome", "Forbid", "Allow", "Unaffected", "Suppress", "TestOffer", "AttunementRequirement", "CreatureType", "DamageReduction", "AttunementGroup", "Unremovable", "Unseen", "Compel", "GrantSense",
    "ControlCreature", "CompanionLimit"]);
/** The events that tell the damage (`event.data.damage`, `event.data.damageByType`). */
const DAMAGE_EVENTS = new Set(["damage.applied", "damage.taken", "damage.subjected", "creature.dropped", "action.completed"]);
/**
 * What is wrong with a list of RuleElements, one message per rule: its shape, an unknown type, or what the rule's
 * own handler refuses (a Modifier without domains), tried without its predicate.
 */
export function ruleIssues(ruleElements) {
    if (!Array.isArray(ruleElements))
        return [{ index: -1, text: "RuleElements must be a list." }];
    return ruleElements.flatMap((rule, index) => {
        const validation = validateRuleElementDefinition(rule, { index });
        if (!validation.ok)
            return [{ index, text: validation.reason ?? validation.code ?? "Invalid" }];
        const type = validation.ruleElement.type;
        if (!DEFAULT_RULE_ELEMENT_REGISTRY.has(type))
            return [{ index, text: `Unknown RuleElement type: ${rule.type}` }];
        if (type === "ResourceCap") {
            // The engine asks these only whether they are 0 (attacks: 1); any other number would silently do nothing.
            const { resources, resource, maximum, max } = validation.ruleElement.data;
            const capped = [].concat(resources ?? resource ?? []);
            const at = number(amountText(maximum ?? max ?? 0)) ?? 0;
            if (capped.includes("attacks") && (at > 1))
                return [{ index, text: "Attacks can only be limited to 1 an Attack action." }];
            if (capped.some(id => ["healing", "temporaryHealth"].includes(id)) && (at > 0)) {
                return [{ index, text: "Regaining Hit Points and Temporary Hit Points can only be limited to 0 (none at all)." }];
            }
        }
        const unread = unreadIssue(rule, validation.ruleElement);
        if (unread)
            return [{ index, ...unread }];
        if (type === "Trigger") {
            // Its Action's own "damage" (not one a rule it gives answers): an event telling none would leave the Action unresolved.
            const { action, event, eventType } = validation.ruleElement.data;
            if (action && !DAMAGE_EVENTS.has(event ?? eventType) && (withEventNumbers(action, { data: { damage: 0, damageByType: {} } }) !== action))
                return [{ index, text: "\"damage\" is known only when damage is dealt or taken, an Action is completed, or a creature drops to 0 Hit Points." }];
            // The Action it carries, as the authority reads it when it runs: it would refuse a broken one, and only then.
            const [broken] = action ? (validateActionDefinition(action, { areaTrigger: true }).errors ?? []) : [];
            if (broken)
                return [{ index, text: `action.${broken.path}: ${broken.reason}` }];
        }
        if (!CONTEXT_FREE.has(type))
            return [];
        const { predicate: _predicate, ...unconditional } = rule;
        if ((type === "AttunementGroup") && _predicate)
            return [{ index, text: "An AttunementGroup has no predicate: it is read before its Item is attuned to." }];
        if ((type === "AttunementRequirement") && _predicate)
            return [{ index, text: "An AttunementRequirement has no predicate: put it in requires." }];
        // A radius that grows with its bearer (Aura of Protection's) is known only with one: any stands in for it here.
        const isUnknown = (value) => evaluateValueExpression(value, {}).code === VALUE_EXPRESSION_CODES.UNKNOWN_CONTEXT_PATH;
        const aura = (type === "Aura") && isUnknown(validation.ruleElement.data.radius);
        const result = evaluateRuleElement({ ...unconditional, type: normalizeRuleElementType(rule.type),
            ...(aura ? { data: { ...validation.ruleElement.data, radius: 5 } } : {}),
            // An amount its creature works out is known only with one, too.
            ...((type === "GrantSense") ? { data: { ...validation.ruleElement.data, range: 5 } } : {}),
            ...(((type === "DamageReduction") && (typeof validation.ruleElement.data.amount === "object")) ? { data: { ...validation.ruleElement.data, amount: 1 } } : {}),
            ...(((type === "CompanionLimit") && isUnknown(validation.ruleElement.data.challenge)) ? { data: { ...validation.ruleElement.data, challenge: 1 } } : {}) }, {}, { index });
        if (!result.ok)
            return [{ index, text: result.reason ?? result.failure?.reason ?? "Invalid" }];
        // An aura's own rules, told of on the aura.
        return (type === "Aura") ? ruleIssues(validation.ruleElement.data.ruleElements).slice(0, 1).map(issue => ({ ...issue, index })) : [];
    });
}
/** The kinds read only from what a creature has standing (grantOwners in documents/actor.mjs), never from an Action. */
const STANDING_KINDS = new Set(["resistance", "immunity", "vulnerability", "conditionImmunity", "reveal", "speed", "sense", "language", "abilityScore",
    "forbid", "allow", "unaffected", "light", "cap", "armorClass", "proficiency", "aura", "testOffer", "creatureType", "attunementGroup", "unremovable", "unseen", "compel",
    "controlCreature", "companionLimit"]);
/** And what a bonus on an Action never reaches: no use of the Action asks for these. */
const STANDING_BONUS = /^(defense|save|resources|movement|speed|initiative|spells|breath|carrying|attunement|pushed)(\.|$)/;
/** The rules of an Action Item, by index, that do nothing there. Not an issue of the list: a save is not refused for it. */
export function standingRules(ruleElements) {
    return (Array.isArray(ruleElements) ? ruleElements : []).flatMap((rule, index) => {
        const kind = KIND_OF_TYPE[normalizeRuleElementType(rule?.type)] ?? "";
        const data = { ...rule?.data, ...rule };
        const domains = [].concat(data.domains ?? data.domain ?? data.selector ?? []);
        return (STANDING_KINDS.has(kind) || ((kind === "bonus") && domains.length && domains.every(domain => STANDING_BONUS.test(domain)))) ? [index] : [];
    });
}
/** Statistics that take a number alone: a die in their Modifier is never rolled. */
const DICELESS = /^(damage|defense|resources|speed|reach|range|attacked|proficiency|dc|spells|breath|carrying|perceived|passive|temporaryHealth|fall|attunement|pushed)(\.|$)|^healing\.received\.(multiplier|ceiling)$/;
/** Whether an expression has dice in it that would have to be rolled. */
const rollsDice = (node) => Boolean(node) && (typeof node === "object") && (((node.type === "dice") && (node.total == null) && ![node.evaluation, node.mode].includes("average")) || Object.values(node).some(rollsDice));
/** What of a valid rule the engine would silently never read, `text` in words and `key` its sheet copy; null when all of it is read. */
function unreadIssue(rule, { type, data }) {
    const issue = (name, text) => ({ key: `WILDPATH.RULES.Unread.${name}`, text });
    if ((type === "Trigger") && rule.predicate)
        return issue("TriggerPredicate", "A Trigger's condition goes in its data (data.predicate), not beside it.");
    const kind = KIND_OF_TYPE[type] ?? "";
    const named = whileOf(rule.predicate ?? data.predicate ?? null);
    if (named && kind && !["trigger", "aura"].includes(kind) && !whilesOf(kind, data).includes(named)) {
        return issue("While", "What it applies to never knows its \"while\", so the rule would never count.");
    }
    if ((data.onlyWhen != null) && !(SITUATIONAL_KINDS.includes(kind)
        && [].concat(data.domains ?? data.domain ?? data.selector ?? []).every(domain => SITUATIONAL_DOMAINS.test(domain)))) {
        return issue("OnlyWhen", "\"Only when\" is asked before a check, a save or Initiative: a bonus, Advantage or a forced outcome on those only.");
    }
    // A rest that fills the pool never reads the amount it regains (Actor#rest); a Long Rest fills what a Short Rest does.
    const filled = { turn: ["shortRest", "longRest"], shortRest: ["shortRest", "longRest"], longRest: ["longRest"] }[data.recovery] ?? [];
    if ((type === "GrantResource") && filled.some(rest => data.regain?.[rest] != null)) {
        return issue("Regain", "Its pool already refills on that rest, so the amount it regains is never used. Set \"Recovers\" to never, or clear the amount.");
    }
    const value = data.valueExpression ?? data.expression ?? data.value;
    if ((type === "Modifier") && rollsDice(value)) {
        const domains = [].concat(data.domains ?? data.domain ?? data.selector ?? []);
        if (domains.some(domain => /^damage(\.|$)/.test(domain)))
            return issue("DamageDice", "A bonus to damage is a number; dice are extra damage (ExtraDamage).");
        if (domains.some(domain => DICELESS.test(domain)))
            return issue("Dice", "This bonus is a number: dice are never rolled for it.");
        if (!modifierDice(value) || value.bonus)
            return issue("MixedDice", "A bonus is dice alone or a number alone. Write \"1d4 + 2\" as two bonuses.");
    }
    if (type === "Aura")
        for (const nested of rowsOf(data.ruleElements)) {
            const nestedKind = KIND_OF_TYPE[normalizeRuleElementType(nested?.type)] ?? "";
            const domains = [].concat(nested?.data?.domains ?? nested?.data?.domain ?? []);
            if (!AURA_KINDS.includes(nestedKind) || nested?.data?.aloft || placeRuleProblem(nested)
                || ((nestedKind === "bonus") && domains.length && domains.every(prepared) && !standingAuraRule(nested))) {
                return issue("Aura", "An aura does not pass this rule on. It gives bonuses to rolls, Armor Class and Speed, Advantage or Disadvantage, resistances, immunities, vulnerabilities, extra damage, Speeds, limits, and Triggers with an Action of their own.");
            }
        }
    return null;
}
