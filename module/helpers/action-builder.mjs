/**
 * The Homebrew Builder's model of an ActionDefinition (homebrew-content-builder.md, second slice): the plain form
 * values the item sheet's Builder tab shows, and the writer that folds submitted values back into the stored
 * definition.
 *
 * Writing is an overlay. A field the user left unchanged writes nothing; a changed one is written over its stored
 * object, and rows are matched by their hidden id. So whatever the builder does not show survives, and
 * `builderToDefinition(definitionToBuilder(d), d)` gives back `d` unchanged.
 */
import { formatFormula, parseFormula } from "./formula.mjs";
import { AREA_PERSISTENCE_EVENTS, AREA_TURN_UNITS, AREA_WALL_SENSES, EFFECT_ENDS_WHEN, REPEAT_SAVE_TIMINGS, validateActionDefinition } from "./action-definitions.mjs";
import { groupSlug, ruleGaps, rowsToRules, rulesToRows } from "./rule-builder.mjs";
import { clone, loose, nextRowId, number, rowsOf } from "./builder-rows.mjs";
import { creatureChoice, creaturesOf, dropCreatureChoice, forgetPart, isPickId, newPick, pickRows, picksOf, withCreatures, withOption, withoutOption, writePick } from "./builder-choices.mjs";
import { addUse, plainWeaponChoice, removeUse, takeAction, useRows, weaponChoices, writeUses } from "./builder-follow-ups.mjs";
import { DEFAULT_COPIED_ITEM_TYPES, DEFAULT_FORM_STATISTICS, DEFAULT_KEPT_ITEM_TYPES } from "./transformations.mjs";
const ROW_SECTIONS = ["costs", "restores", "targetPools", "triggers", "damage", "healing", "effects", "picks", "uses"];
/** Whether a submitted value differs from the builder's own value; only fields the form sent are compared. */
function differs(submitted, model) {
    if (Array.isArray(model)) {
        const rows = rowsOf(submitted);
        // A list of plain values (a multi-select's, in its own order) is a set.
        if ([...rows, ...model].every(entry => typeof entry !== "object"))
            return (rows.length !== model.length) || rows.some(entry => !model.includes(entry));
        return (rows.length !== model.length) || rows.some((row, index) => differs(row, model[index]));
    }
    if (submitted && (typeof submitted === "object")) {
        return Object.entries(submitted).some(([key, value]) => differs(value, model?.[key]));
    }
    return loose(submitted) !== loose(model);
}
/** Comma-separated text as its list, and back. */
const listOf = (text) => String(text ?? "").split(",").map(entry => entry.trim()).filter(Boolean);
const textOf = (list) => (Array.isArray(list) ? list : []).join(", ");
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** The tags with a field of their own; a school is one of `school:<name>`, and every other tag is in the free list. */
const TAG_FIELDS = Object.freeze({ spell: "spell", magical: "magical", verbal: "component:verbal",
    somatic: "component:somatic", material: "component:material", ritual: "ritual", cantrip: "cantrip" });
export const SPELL_SCHOOLS = Object.freeze(["abjuration", "conjuration", "divination", "enchantment", "evocation", "illusion",
    "necromancy", "transmutation"]);
const isSchool = (tag) => String(tag).startsWith("school:");
const isFreeTag = (tag) => !isSchool(tag) && !Object.values(TAG_FIELDS).includes(String(tag));
/** The attack properties with a checkbox, by field. */
const ATTACK_PROPERTIES = Object.freeze({ finesse: "finesse", light: "light", thrown: "thrown", twoHanded: "two-handed",
    heavy: "heavy", loading: "loading" });
/** Known parts of a predicate that asks for all of them: `read` takes each part and says whether it knew it. */
function everyPart(predicate, read) {
    const parts = (same(Object.keys(predicate), ["all"]) && Array.isArray(predicate.all)) ? predicate.all : [predicate];
    return parts.every(read);
}
const allOf = (parts) => (parts.length > 1 ? { all: parts } : (parts[0] ?? null));
const SEEN = { equals: { path: "seenBySource", value: true } };
const TYPE_PATH = "actor.system.details.type";
const ALIGNMENT_PATH = "actor.system.details.alignment";
const oneOfAt = (path, values) => ((values.length > 1) ? { oneOf: { path, values: [...values] } } : { equals: { path, value: values[0] } });
/** Which creatures it may target (`targeting.eligible`): one its user sees, of some creature types or alignments; null when it asks more. */
function eligibility(predicate) {
    const found = { seen: false, types: [], alignments: [] };
    if (!predicate)
        return found;
    return everyPart(predicate, part => {
        if (same(part, SEEN) && !found.seen)
            return found.seen = true;
        const [key, path] = ((part?.equals ?? part?.oneOf)?.path === ALIGNMENT_PATH) ? ["alignments", ALIGNMENT_PATH] : ["types", TYPE_PATH];
        const values = same(part, { equals: { path, value: part?.equals?.value } }) ? [part.equals.value]
            : (same(part, { oneOf: { path, values: part?.oneOf?.values } }) ? part.oneOf.values : null);
        if (!Array.isArray(values) || !values.length || found[key].length)
            return false;
        found[key] = values;
        return true;
    }) ? found : null;
}
const HURT = (damaged) => ({ equals: { path: "damaged", value: damaged } });
const OWN_TURN = { equals: { path: "ownTurn", value: true } };
// The place Hide asks for (common-actions.mts).
const HIDDEN_PLACE = { any: [{ equals: { path: "obscured", value: "heavily" } }, { not: { oneOf: { path: "coverFromFoes", values: ["none", "half"] } } }] };
const notJustStarted = (condition) => ({ not: { equals: { path: `startedThisTurn.${condition}`, value: true } } });
/** What its user must be for it to be used (`requires`), as fields; null when it asks more than they show. */
function requirement(predicate) {
    const found = { condition: "", laterTurn: false, ownTurn: false, hidden: false, health: "", stage: null };
    if (!predicate)
        return found;
    return everyPart(predicate, part => {
        if (same(part, OWN_TURN))
            return found.ownTurn = true;
        if (same(part, HIDDEN_PLACE))
            return found.hidden = true;
        if (!found.health && (same(part, HURT(true)) || same(part, HURT(false))))
            return Boolean(found.health = part.equals.value ? "damaged" : "unhurt");
        if (!found.stage && same(part, { itemStage: { atLeast: part?.itemStage?.atLeast } }))
            return Boolean(found.stage = number(part.itemStage.atLeast));
        if (found.condition && same(part, notJustStarted(found.condition)))
            return found.laterTurn = true;
        if (found.condition || !same(part, { hasCondition: part?.hasCondition }))
            return false;
        found.condition = String(part.hasCondition);
        return true;
    }) ? found : null;
}
/** The early endings the Builder offers, by key: the engine's own that need nothing more, and casting a spell. */
const CASTS = { when: "acts", actions: { tagsAny: ["cast"] } };
const CASTS_ALOUD = { when: "acts", actions: { tagsAll: ["cast", "component:verbal"] } };
export const EFFECT_ENDINGS = Object.freeze([...EFFECT_ENDS_WHEN.filter((ending) => !["statusEnds", "sourceFar", "turnEndFar", "place"].includes(ending)), "sourceIncapacitated", "casts", "castsAloud", "brightLight", "sunlight", "leavesWater"]);
/** Endings by where its creature's move ends (`place`). */
const PLACE_ENDINGS = {
    brightLight: { when: "place", where: { equals: { path: "inBrightLight", value: true } } },
    sunlight: { when: "place", where: { equals: { path: "inSunlight", value: true } } },
    leavesWater: { when: "place", where: { not: { equals: { path: "environment.water", value: true } } } }
};
const endingOf = (key) => ({ sourceIncapacitated: { when: "incapacitated", of: "source" }, casts: clone(CASTS), castsAloud: clone(CASTS_ALOUD), ...clone(PLACE_ENDINGS) }[key] ?? key);
/** An effect's early endings as keys in the offered order; null when one has no key. */
function endingKeys(endsWhen) {
    const keys = (endsWhen == null ? [] : [endsWhen].flat()).map(ending => EFFECT_ENDINGS.find(key => same(endingOf(key), ending)) ?? null);
    return keys.includes(null) ? null : EFFECT_ENDINGS.filter(key => keys.includes(key));
}
const endingsOf = (effect) => [effect.endsWhen ?? [], effect.metadata?.endsWhen ?? []].flat();
/** The tags of the Actions whose area ends a lasting area it reaches; null when it says more ("leaves", only some fields). */
function reachedTags(entries) {
    const list = Array.isArray(entries) ? entries : [];
    if (!list.length)
        return [];
    const tags = list[0]?.actions?.tagsAny;
    return (list.length === 1) && Array.isArray(tags) && same(list[0], { actions: { tagsAny: tags } }) ? tags : null;
}
/**
 * One thing a lasting area does (`area.persistence.triggers`): when, and the save, damage and condition of the Action it
 * runs. Its first damage row and first condition are shown; the rest of that Action is kept.
 */
function triggerRow(trigger, options) {
    const action = definitionToBuilder(trigger?.action, options);
    const [damage] = action.damage;
    const [effect] = action.effects;
    const condition = (effect?.kind === "condition") && !effect.removes;
    return { events: AREA_PERSISTENCE_EVENTS.filter((event) => (trigger?.on ?? []).includes(event)), once: trigger?.once ?? "", per: trigger?.per ?? null,
        formula: damage?.formula ?? "", formulaReadOnly: damage?.formulaReadOnly === true, damageType: damage?.damageType ?? "",
        save: action.roll.kind === "save" ? action.roll.saveAbility : "", saveReadOnly: !["none", "save"].includes(action.roll.kind),
        dc: action.roll.dc, dcReadOnly: action.dcReadOnly, onSuccess: action.roll.onSuccess,
        condition: condition ? effect.conditionId : "", conditionReadOnly: Boolean(effect) && !condition };
}
/** The DC as builder text: a number, a formula, its target's number ("target ac", "target passive perception"), or null when only Advanced can show it. */
function dcText(dc) {
    if (dc == null)
        return "";
    if (typeof dc === "number")
        return String(dc);
    const data = dc;
    if (data.against)
        return `target ${String(data.against).replace(".", " ")}`;
    if (Number.isFinite(Number(data.value ?? data.dc)) && ((data.value ?? data.dc) !== null))
        return String(Number(data.value ?? data.dc));
    return formatFormula(data.valueExpression ?? data.expression);
}
/** What a successful save does to the damage: "half", "none", "full", or "mixed" when the rows disagree. */
function saveSuccessDamage(damage) {
    const values = new Set(damage.map(component => {
        const policy = component.saveOutcomePolicy ?? component.savePolicy;
        if (!policy)
            return "full";
        return String(typeof policy === "object" ? (policy.success ?? policy.onSuccess ?? "full") : policy);
    }));
    return values.size > 1 ? "mixed" : ([...values][0] ?? "half");
}
/** A definition's costs as its ways to pay: each `anyOf` option, or `allOf` as the one way. */
function costGroups(costs) {
    if (Array.isArray(costs?.anyOf))
        return costs.anyOf.map((option) => [...(Array.isArray(option) ? option : [])]);
    return [[...(Array.isArray(costs?.allOf) ? costs.allOf : [])]];
}
/** Costs paying one of `groups`: `allOf` for a single way, `anyOf` for more; other stored keys are kept. */
function withCostGroups(costs, groups) {
    const { allOf: _allOf, anyOf: _anyOf, ...rest } = costs ?? {};
    const kept = groups.filter(group => group.length);
    return kept.length > 1 ? { ...rest, anyOf: kept } : { ...rest, allOf: kept[0] ?? [] };
}
/** A damage row's type chosen when used (a Breath Weapon's): the damage-type choice that sets only that row. */
function damageTypeChoiceOf(configuration, componentId) {
    return (Array.isArray(configuration) ? configuration : []).find(entry => (entry?.type === "damage-type")
        && (entry.effects?.length === 1) && ["replaceDamageType", "replace-damage-type"].includes(entry.effects[0]?.type)
        && (entry.effects[0].componentIds?.length === 1) && (entry.effects[0].componentIds[0] === componentId)
        && ((entry.effects[0].damageTypeChoiceId ?? entry.id) === entry.id)) ?? null;
}
/**
 * "Apply one of these effects": the keepEffect choice and its `mode`. It is `simple` when the Builder can rebuild it whole:
 * it is about every effect and nothing else, each option keeps one, and dice choosing it are 1dN for its N effects in order.
 */
function effectChoiceOf(definition) {
    const configuration = definition.configuration;
    const entry = (Array.isArray(configuration) ? configuration : []).find(choice => ["option", "select-one"].includes(choice?.type) && !isPickId(choice.id)
        && (choice.effects?.length === 1) && ["keepEffect", "keep-effect"].includes(choice.effects[0]?.type));
    if (!entry)
        return null;
    const { keep, effectIds } = entry.effects[0];
    const options = entry.options ?? [];
    const effects = (Array.isArray(definition.effects) ? definition.effects : []).map(effect => effect?.id);
    const draw = (definition.draw?.choiceId === entry.id) ? definition.draw : null;
    const mode = (draw?.formula || options.some(option => Array.isArray(option?.range))) ? "dice" : "user";
    // One about some of its effects (another always applies) or about damage too is never rebuilt over all of them.
    const whole = !effectIds || ((effectIds.length === effects.length) && effects.every(id => effectIds.includes(id)));
    const single = !keep || Object.values(keep).every(ids => Array.isArray(ids) && (ids.length === 1));
    const only = (value, keys) => Object.keys(value).every(key => (value[key] == null) || keys.includes(key));
    const known = (mode === "user") ? !draw : (draw && only(draw, ["choiceId", "formula"]) && (draw.formula === `1d${effects.length}`)
        && (options.length === effects.length) && options.every((option, index) => only(option, ["id", "label", "value", "range"])
        && same(option.range, [index + 1, index + 1]) && same(keep?.[option.value], [effects[index]])));
    return { entry, mode, simple: Boolean(whole && single && known) };
}
/**
 * The "apply one of these" choice of `was` (the definition before its effects changed) rebuilt over the effects `next` has now,
 * keeping each remaining option's label; as `mode` when given, else as it was.
 */
function syncEffectChoice(next, was, mode) {
    const found = effectChoiceOf(was);
    const kind = mode ?? found?.mode ?? "all";
    if (found ? !found.simple : (kind === "all"))
        return;
    // An Action has one draw: another choice's stays.
    if (next.draw && (next.draw.choiceId !== found?.entry.id)) {
        if (kind === "dice")
            return;
    }
    else
        delete next.draw;
    const effects = Array.isArray(next.effects) ? next.effects : [];
    const configuration = [...(next.configuration ?? [])].filter(entry => !found || (entry.id !== found.entry.id));
    if ((effects.length < 2) || (kind === "all")) {
        next.configuration = configuration;
        return;
    }
    const keep = found?.entry.effects[0].keep;
    const labels = new Map((found?.entry.options ?? []).map((option) => [String(keep?.[option.value]?.[0] ?? option.value), option.label]));
    const option = (index) => `effect-option-${index + 1}`;
    const entry = { ...(found?.entry ?? { id: "effect-choice", type: "option", label: "WILDPATH.BUILDER.EffectChoice", required: true }),
        options: effects.map((effect, index) => ({ id: option(index), value: option(index),
            label: labels.get(effect.id) ?? effect.name ?? effect.conditionId ?? `Effect ${index + 1}`,
            ...(kind === "dice" ? { range: [index + 1, index + 1] } : {}) })),
        effects: [{ type: "keepEffect", effectIds: effects.map(effect => effect.id),
                keep: Object.fromEntries(effects.map((effect, index) => [option(index), [effect.id]])) }] };
    next.configuration = [...configuration, entry];
    if (kind === "dice")
        next.draw = { choiceId: entry.id, formula: `1d${effects.length}` };
}
/** Spell slot levels a resource choice offers, by `spell-slot.<level>` (Foundry may store the map nested). */
function slotLevels(map) {
    if (!map || (typeof map !== "object"))
        return [];
    const entries = Object.entries(map).flatMap(([key, value]) => (key === "spell-slot" && value && (typeof value === "object")
        ? Object.keys(value).map(level => `spell-slot.${level}`) : [key]));
    const levels = entries.map(key => /^spell-slot\.(\d)$/.exec(key)?.[1]).map(Number);
    return levels.every(level => level >= 1) ? levels : [];
}
/** The one level a spell is cast at with no slot spent (an item's, a follow-up's): its `fromCast` choice, or null. */
function fixedCastLevel(entry) {
    const level = entry?.options?.[0]?.value;
    return (entry?.type === "option") && (entry.fromCast === true) && (entry.options.length === 1) && Number.isInteger(level) ? level : null;
}
/** The configuration choice that spends a spell slot (or fixes the level it is cast at, `fixed`), its levels and its damage scaling. */
export function spellSlotChoice(configuration) {
    const list = Array.isArray(configuration) ? configuration : [];
    const paid = list.findIndex(entry => (entry?.type === "resource") && slotLevels(entry.levelByResourceId).length);
    const index = paid < 0 ? list.findIndex(entry => fixedCastLevel(entry) !== null) : paid;
    if (index < 0)
        return null;
    const entry = list[index];
    const fixed = fixedCastLevel(entry);
    return { index, entry, levels: fixed === null ? slotLevels(entry.levelByResourceId) : [fixed], fixed, scale: scaleOf(entry, "upcast") };
}
/** What each level (or charge) above the first adds, by field: dice to the first damage or healing row, targets, or feet of area or push. */
const SCALES = { upcast: "scaleDamage", healing: "scaleHealing", targets: "scaleTargets", area: "scaleArea", push: "scalePush" };
const ROWS_OF_SCALE = { upcast: "damage", healing: "healing" };
const SCALE_KEYS = Object.keys(SCALES);
const isScale = (effect, key) => [SCALES[key], SCALES[key].replace(/[A-Z]/, letter => `-${letter.toLowerCase()}`)].includes(effect?.type);
const scaleOf = (entry, key) => (entry?.effects ?? []).find((effect) => isScale(effect, key)) ?? null;
/** Dice scaling with a flat amount (`bonus`), or none, has no field. */
const scaleReadOnly = (scale) => Boolean(scale) && (!scale.dice || (scale.bonus != null)
    || (formatFormula({ type: "dice", number: scale.dice.number ?? 1, faces: scale.dice.faces }) === null));
/** A choice's scaling as fields. */
function scaleFields(entry) {
    const dice = (key) => {
        const scale = scaleOf(entry, key);
        return scale?.dice ? (formatFormula({ type: "dice", number: scale.dice.number ?? 1, faces: scale.dice.faces }) ?? "") : "";
    };
    const each = (key) => {
        const scale = scaleOf(entry, key);
        return scale ? (scale.perLevel ?? 1) : null;
    };
    return { upcast: dice("upcast"), healing: dice("healing"), targets: each("targets"), area: each("area"), push: each("push") };
}
/** `entry`'s effects with its scaling written from the submitted fields, each counting from `base`. */
function writeScales(entry, { next, submitted, model, options, errors, section, base }) {
    const { value, changed } = fields(submitted, model);
    let effects = (entry.effects ?? []).map((effect) => (SCALE_KEYS.some(key => isScale(effect, key)) ? { ...effect, baseLevel: base } : effect));
    for (const key of SCALE_KEYS) {
        const old = effects.find(effect => isScale(effect, key)) ?? null;
        if (!changed(key) || ((key in ROWS_OF_SCALE) && scaleReadOnly(old)))
            continue;
        const start = old ?? { type: SCALES[key], levelChoiceId: entry.id, baseLevel: base };
        let scale = null;
        if ((key === "upcast") || (key === "healing")) {
            const text = String(value(key) ?? "").trim();
            const expression = text ? readFormula(text, `${section}.${key}`, errors, { abilities: options.abilities ?? null }) : null;
            if (text && !expression)
                continue;
            if (expression && (expression.type !== "dice")) {
                errors.push({ field: `${section}.${key}`, key: "DiceOnly", data: {} });
                continue;
            }
            if (expression)
                scale = { ...start, componentIds: [next[ROWS_OF_SCALE[key]]?.[0]?.id].filter(Boolean),
                    dice: { number: expression.number, faces: expression.faces } };
        }
        else {
            const each = Math.trunc(number(value(key)) ?? 0);
            if (each > 0)
                scale = { ...start, perLevel: each };
        }
        effects = old ? effects.flatMap(effect => (effect === old ? (scale ? [scale] : []) : [effect])) : (scale ? [...effects, scale] : effects);
    }
    return effects;
}
/** Scaling no field shows: a flat amount, another row's, another base than `base`, or keys beside those the Builder writes. */
function scaleGaps(entry, base, d) {
    return SCALE_KEYS.flatMap(key => {
        const scale = scaleOf(entry, key);
        if (!scale)
            return [];
        const known = ["type", "levelChoiceId", "baseLevel", ...((key in ROWS_OF_SCALE) ? ["componentIds", "dice"] : ["perLevel"])];
        const rows = (key in ROWS_OF_SCALE) ? ROWS_OF_SCALE[key] : null;
        const shown = Object.entries(scale).every(([field, value]) => known.includes(field) || (value == null)) && ((scale.baseLevel ?? base) === base)
            && (!rows || (!scaleReadOnly(scale) && ((scale.componentIds ?? []).join() === [d[rows]?.[0]?.id].filter(Boolean).join())));
        return shown ? [] : [`configuration.${key === "upcast" ? key : SCALES[key]}`];
    });
}
/** Charges its user chooses to spend (an item's "1 to 3 charges"): one option for each amount, costing that many of one pool. */
export function chargeChoice(configuration) {
    const entry = (Array.isArray(configuration) ? configuration : []).find(choice => ["option", "select-one"].includes(choice?.type)
        && Array.isArray(choice.options) && choice.options.length && choice.options.every((option, index) => {
        const pool = choice.options[0]?.effects?.[0]?.cost?.allOf?.[0]?.capability;
        return Number.isInteger(option?.value) && (option.value === choice.options[0].value + index)
            && Object.keys(option).every(key => ["id", "label", "value", "effects"].includes(key))
            && same(option.effects, [{ type: "add-cost", cost: { allOf: [{ capability: pool, amount: option.value }] } }]);
    }));
    return entry ? { entry, pool: String(entry.options[0].effects[0].cost.allOf[0].capability), min: Number(entry.options[0].value),
        max: Number(entry.options.at(-1).value) } : null;
}
/** What stands for the number of charges chosen, once their choice binds it (`bindChoice`). */
const chargesToken = (entry) => `{{${(entry.effects ?? []).find((effect) => effect?.type === "bindChoice")?.token ?? entry.id}}}`;
const isSuccessOnly = (policy) => String(policy ?? "").toLowerCase() === "success";
const isFailureOnly = (policy) => ["failure", "failed", "fail"].includes(String(policy ?? "").toLowerCase());
/** A transformation as fields: into what, whose, what is kept, its Hit Points and how it ends. `forms` is null when only Advanced can list them. */
function transformFields(d, forms) {
    const t = d.transform ?? null;
    const challenge = t?.limits?.challenge ?? "";
    return { into: !t ? "" : t.revert ? "revert" : (t.formFrom === "target") ? "target" : "form", forms: forms ?? [], targets: t?.targets === true,
        takes: [...(t?.takes ?? DEFAULT_FORM_STATISTICS)], keepItemTypes: [...(t?.keepItemTypes ?? DEFAULT_KEPT_ITEM_TYPES)],
        copies: [...(t?.copies ?? DEFAULT_COPIED_ITEM_TYPES)], keepsSpellcasting: t?.keepsSpellcasting === true,
        hitPoints: (t?.temporaryHealth === "form") ? ((t.untilTemporaryHealthLost === false) ? "temporaryKept" : "temporary") : t?.hitPoints ?? "",
        value: (typeof t?.duration?.value === "number") ? t.duration.value : null, units: t?.duration?.units ?? "hours",
        concentration: t?.concentration === true, limit: (typeof challenge === "number") ? "number" : challenge, challenge: (typeof challenge === "number") ? challenge : null,
        status: t?.status ?? "" };
}
/** What a summon's formulas may also name: the level it is cast at. */
export const CAST_LEVEL = { castlevel: { type: "context", path: "castLevel" } };
const summonFormula = (value) => (isExpression(value) ? formatFormula(value, { variables: CAST_LEVEL }) : (value == null) ? "" : String(value));
/** What its summoner's numbers add to each creature, by field. */
export const SUMMON_BONUSES = ["hp", "ac", "attackDamage", "saveDamage", "healing"];
/** The early endings of a summon with nothing more to say, and those told by feet. */
export const SUMMON_ENDINGS = Object.freeze(["damaged", "itemGone", "itemLost"]);
const SUMMON_DISTANCES = [["far", "sourceFar"], ["placeFar", "placeFar"]];
/** What a creature that acts only when told costs its summoner. */
const COMMANDED = { allOf: [{ capability: "bonus-action", amount: 1 }] };
/** How many come: the one number, or the formula each creature on its list shares; null when they differ. */
function summonCount(summon, creatures) {
    const counts = summon?.counts ?? [];
    if (!counts.length)
        return String(summon?.count ?? 1);
    const shared = creatures?.length && (counts.length === creatures.length)
        && counts.every(entry => creatures.includes(entry?.actorRef) && same(entry.count, counts[0].count));
    return shared ? summonFormula(counts[0].count) : null;
}
/** A summon's early endings as fields, or null when one says more. */
function summonEndings(endsWhen) {
    const found = { ends: [], far: null, placeFar: null };
    for (const ending of [endsWhen ?? []].flat()) {
        const distance = SUMMON_DISTANCES.find(([, when]) => Number.isFinite(ending?.feet) && same(ending, { when, feet: ending.feet }));
        if (distance && (found[distance[0]] === null))
            found[distance[0]] = ending.feet;
        else if (SUMMON_ENDINGS.includes(ending))
            found.ends.push(ending);
        else
            return null;
    }
    return found;
}
/** A summon as fields: which creatures, how many, how long, and what they are to their summoner. */
function summonFields(d, creatures, abilities) {
    const s = d.summon ?? null;
    return { creatures: creatures ?? [], count: summonCount(s, creatures) ?? "", rounds: summonFormula(s?.rounds) ?? "", concentration: s?.concentration === true,
        initiative: s?.initiative ?? "", uncontrolled: s?.uncontrolled === true, commanded: same(s?.controllerCosts, COMMANDED), leavesAtDeath: s?.leavesAtDeath === true,
        limit: (typeof s?.limit === "number") ? s.limit : null, matchAttacks: Boolean(s?.match?.attacks), matchSaves: Boolean(s?.match?.saves),
        ...(summonEndings(s?.endsWhen) ?? { ends: [], far: null, placeFar: null }), fades: s?.fades ?? null,
        ...Object.fromEntries(SUMMON_BONUSES.map(key => [key, summonFormula(s?.bonuses?.[key]) ?? ""])),
        rules: rulesToRows(s?.rules, { abilities }) };
}
/** The choices with a section of their own, which the Choices rows leave to it. */
function claimedChoices(d) {
    const effectChoice = effectChoiceOf(d);
    return [spellSlotChoice(d.configuration)?.entry, chargeChoice(d.configuration)?.entry, effectChoice?.simple ? effectChoice.entry : null];
}
/** The one thing an Action costs its creature's controller, empty for nothing; null when it is more than one, or a choice. */
function controllerCostOf(costs) {
    const all = costGroups(costs).flat();
    if (!all.length)
        return {};
    const [cost] = all;
    return ((all.length === 1) && Object.keys(cost).every(key => ["capability", "amount"].includes(key)) && Number.isInteger(cost.amount ?? 1)) ? cost : null;
}
/** The builder's form values for a stored definition, plus what the form needs to show (`readOnly`, counts). */
export function definitionToBuilder(definition, { abilities = null, localize } = {}) {
    const d = definition ?? {};
    // Each way to pay is an option; rows of one option are paid together (Multiattack's attacks: its pool, or the Action).
    const groups = costGroups(d.costs);
    const simpleCosts = groups.flat().every(requirement => (typeof requirement?.capability === "string")
        && Object.keys(requirement).every(key => ["capability", "amount", "unit"].includes(key)));
    const controllerCost = controllerCostOf(d.controllerCosts);
    const range = d.range ?? null;
    const targeting = d.targeting ?? null;
    const area = d.area ?? null;
    const persistence = area?.persistence ?? null;
    const rolls = [d.attack && "attack", d.save && "save", d.check && "check"].filter(Boolean);
    const damage = Array.isArray(d.damage) ? d.damage : [];
    const dc = dcText(d.save?.dc ?? d.check?.dc);
    const effectChoice = effectChoiceOf(d);
    const slot = spellSlotChoice(d.configuration);
    const charges = chargeChoice(d.configuration);
    const reroll = d.rider?.rerollDamage?.count ?? null;
    const rerollSpent = Boolean(charges) && (reroll === chargesToken(charges.entry));
    const rerollCount = (rerollSpent || (reroll === null)) ? "" : (typeof reroll === "number") ? String(reroll) : formatFormula(reroll);
    const tags = Array.isArray(d.tags) ? d.tags : [];
    const eligible = eligibility(targeting?.eligible);
    const requires = requirement(d.requires);
    const properties = d.attack?.properties ?? [];
    const forms = creaturesOf(d, d.transform, "formRef");
    const summoned = creaturesOf(d, d.summon, "actorRef");
    return {
        basics: { spell: tags.includes("spell"), magical: tags.includes("magical"), verbal: tags.includes("component:verbal"),
            somatic: tags.includes("component:somatic"), material: tags.includes("component:material"), ritual: tags.includes("ritual"),
            rest: d.rest ?? "", cantrip: tags.includes("cantrip"), school: tags.find(isSchool)?.slice("school:".length) ?? "", tags: textOf(tags.filter(isFreeTag)),
            // The classes (by identifier) that can learn it: the level-up dialog and a Spell Scroll's reader look here.
            spellLists: textOf(d.metadata?.spellLists),
            // It goes on with a spell already cast, so it casts none and keeps that one's concentration.
            followUp: d.metadata?.followUp === true },
        // Its user concentrates on it, though nothing it sustains is automated (an effect or area has its own concentration).
        sustain: { concentration: Boolean(d.concentration), value: (typeof d.concentration?.duration?.value === "number") ? d.concentration.duration.value : null,
            units: d.concentration?.duration?.units ?? "" },
        requires: requires ?? requirement(null),
        requiresReadOnly: requires === null,
        costs: simpleCosts ? groups.flatMap((group, option) => group.map(requirement => ({ capability: requirement.capability,
            amount: requirement.amount ?? 1, option: option + 1 }))) : [],
        costsReadOnly: !simpleCosts,
        // A minute or longer to use, which a started combat refuses.
        longUse: { value: number(d.longUse?.value), units: d.longUse?.units ?? "minutes" },
        // `controllerPool`: what it costs its creature's controller (a summoner's Bonus Action, a crew's Action).
        sequence: { replacesAttack: d.replacesAttack === true, attunement: d.attunement || "attuned", controllerPool: controllerCost?.capability ?? "", controllerAmount: controllerCost?.amount ?? 1 },
        controllerCostsReadOnly: controllerCost === null,
        costOptions: groups.length > 1,
        // Pools the Action refills when used (Multiattack refills its attacks' pools).
        restores: (Array.isArray(d.restores) ? d.restores : []).map((entry) => ({ resourceId: entry.resourceId ?? entry.resource ?? "",
            amount: entry.amountExpression ? (formatFormula(entry.amountExpression) ?? "") : (entry.amount ?? 1),
            amountReadOnly: Boolean(entry.amountExpression) && (formatFormula(entry.amountExpression) === null), refuseWhenFull: entry.refuseWhenFull === true })),
        // What it gives back to or takes from its targets' pools: a number, a formula or "all".
        targetPools: (Array.isArray(d.targetPools) ? d.targetPools : []).map((entry) => ({ resourceId: entry.resourceId ?? "",
            amount: entry.amountExpression ? (formatFormula(entry.amountExpression) ?? "") : (entry.amount ?? 1),
            amountReadOnly: Boolean(entry.amountExpression) && (formatFormula(entry.amountExpression) === null), takes: entry.takes === true,
            maxLevel: entry.maxLevel ?? null, on: entry.on ?? "failure" })),
        range: {
            type: range?.type ?? "",
            distance: (range?.type === "ranged" ? range?.normal?.value : range?.distance?.value) ?? null,
            long: range?.long?.value ?? null
        },
        targets: { type: targeting?.type ?? "", count: typeof targeting?.count === "number" ? targeting.count : null,
            // "Up to N": the user may choose fewer, down to this many.
            atLeast: targeting?.refinementPolicy?.minSelections ?? null, choose: targeting?.refinementPolicy?.requiresSelection === true,
            notHostile: targeting?.notHostile === true, notSelf: targeting?.notSelf === true, selfIfNone: targeting?.selfIfNone === true,
            repeatable: targeting?.repeatable === true, maxSize: targeting?.maxSize ?? "", seen: eligible?.seen ?? false,
            creatureTypes: eligible?.types ?? [], alignments: eligible?.alignments ?? [], sourceCondition: targeting?.sourceCondition ?? "" },
        // Used from the space of a creature bonded to its user (acting-origin.mjs).
        actsFrom: { bond: d.actsFrom?.bond ?? "", status: d.actsFrom?.status ?? "", within: d.actsFrom?.within ?? null,
            ownSight: d.actsFrom?.sight === "own", orSelf: d.actsFrom?.orSelf === true },
        eligibleReadOnly: eligible === null,
        targetCountReadOnly: (targeting?.count != null) && (typeof targeting.count !== "number"),
        area: {
            shape: area?.shape ?? "",
            // A ValueExpression size (a table on a class level) has no number to show; it stays while no number replaces it.
            size: (typeof area?.size?.value === "number") ? area.size.value : null,
            width: area?.width?.value ?? null,
            height: area?.height?.value ?? null,
            lasting: Boolean(persistence),
            // A ValueExpression (Magic Circle's, by cast level) has no number to show; it stays while no number replaces it.
            rounds: (typeof persistence?.duration?.value === "number") ? persistence.duration.value : null,
            until: AREA_TURN_UNITS.includes(persistence?.duration?.unit) ? persistence.duration.unit : "",
            concentration: Boolean(persistence?.concentration),
            obscures: persistence?.obscures ?? "",
            affects: persistence?.affects ?? "",
            surface: persistence?.surface ?? "",
            difficult: Boolean(persistence?.difficultTerrain),
            difficultCost: persistence?.difficultTerrain ? persistence.difficultTerrain.cost ?? 2 : null,
            replaces: persistence?.replacesEarlier === true,
            beyond: persistence?.endsBeyond ?? null,
            ends: [persistence?.endsWhen ?? []].flat(),
            blocks: AREA_WALL_SENSES.filter((sense) => (persistence?.blocks ?? []).includes(sense)),
            // Not for players until it goes off (a glyph).
            hidden: persistence?.hidden === true,
            endedBy: textOf(reachedTags(persistence?.endsWhenReached))
        },
        endedByReadOnly: reachedTags(persistence?.endsWhenReached) === null,
        // What a lasting area does to the creatures in it.
        triggers: (Array.isArray(persistence?.triggers) ? persistence.triggers : []).map((trigger) => triggerRow(trigger, { abilities })),
        roll: {
            kind: rolls.length > 1 ? "mixed" : (rolls[0] ?? "none"),
            // Numbers of its own in place of its user's: the attack's whole bonus, and what is added to a spell's save DC.
            fixedBonus: d.attack?.fixedBonus ?? null,
            dcBonus: d.spellDcBonus ?? null,
            attackType: d.attack?.type ?? "melee",
            statistic: d.attack?.statistic ?? "weapon",
            finesse: properties.includes("finesse"),
            light: properties.includes("light"),
            thrown: properties.includes("thrown"),
            twoHanded: properties.includes("two-handed"),
            heavy: properties.includes("heavy"),
            loading: properties.includes("loading"),
            // The kind of ammunition each attack spends ("arrow").
            ammunition: d.ammunition ?? "",
            proficient: d.attack?.proficient === true,
            // One ability, or the better of two (a longer list is a gap).
            ability: [d.attack?.ability ?? ""].flat()[0] ?? "",
            abilityOr: Array.isArray(d.attack?.ability) ? (d.attack.ability[1] ?? "") : "",
            // A weapon attack's kind (Weapon Mastery needs its base weapon), and its mastery property.
            weaponCategory: d.attack?.weapon?.category ?? "",
            weaponBase: d.attack?.weapon?.base ?? "",
            mastery: d.attack?.weapon?.mastery ?? "",
            // `check:<skill or ability>`: its targets make that check in the save's place (a longer list is a gap).
            saveAbility: d.save?.check ? `check:${d.save.check[0] ?? ""}` : d.save?.ability ?? "",
            checkAbility: d.check?.ability ?? "",
            checkSkill: d.check?.skill ?? "",
            checkTool: d.check?.tool ?? "",
            // A contest: the skills its target may answer with, in place of a DC.
            contest: textOf(d.check?.contest?.skills),
            contestTie: d.check?.contest?.tie ?? "opponent",
            dc: dc ?? "",
            onSuccess: saveSuccessDamage(damage)
        },
        dcReadOnly: dc === null,
        // A dying target becomes stable; the Action it answers is stopped (on a failed save, when it has one).
        outcome: { stabilize: d.stabilize === true, counters: d.counters === true },
        // The creatures it summons (by UUID; more than one: its user chooses), how many, for how long; those a die or a search
        // decides, and a copy of its target (`copyTarget`), are Advanced only.
        summon: summonFields(d, summoned, abilities),
        summonReadOnly: d.summon?.copyTarget != null,
        summonedReadOnly: summoned === null,
        summonCountReadOnly: summonCount(d.summon, summoned) === null,
        summonEndingsReadOnly: summonEndings(d.summon?.endsWhen) === null,
        // The parts of it whose stored value no field shows, kept until something is written there.
        summonUnshown: [...(summonFormula(d.summon?.rounds) === null ? ["rounds"] : []), ...SUMMON_BONUSES.filter(key => summonFormula(d.summon?.bonuses?.[key]) === null)],
        transform: transformFields(d, forms),
        // Forms a search or a die decides, a duration by class level, and limits that grow with a class level are Advanced only.
        formsReadOnly: forms === null,
        transformTimeReadOnly: Boolean(d.transform?.duration?.class) || isExpression(d.transform?.duration?.value),
        transformLimitReadOnly: Boolean(d.transform?.limits) && (d.transform.limits.challenge == null),
        // The Items it gives its user (by UUID), how many, for how long; those a choice picks are Advanced only.
        grants: { items: (Array.isArray(d.grantItems?.items) ? d.grantItems.items : []).map(String), quantity: isExpression(d.grantItems?.quantity) ? formatFormula(d.grantItems.quantity) ?? "" : d.grantItems?.quantity ?? "",
            lasts: d.grantItems?.lasts?.until ?? (d.grantItems?.lasts ? "time" : ""), value: d.grantItems?.lasts?.value ?? 1, units: d.grantItems?.lasts?.units ?? "hours",
            replaces: d.grantItems?.replaces === true },
        grantsReadOnly: Boolean(d.grantItems?.choiceId),
        // Which of the effects apply; read-only when the choice is more than one effect each. An Action has one draw, so with
        // another choice's (a table's) the dice are not offered.
        choices: { effectMode: effectChoice?.mode ?? "all" },
        effectChoiceReadOnly: effectChoice?.simple === false,
        // What its user chooses as it is used, and what each option changes.
        picks: pickRows(picksOf(d, claimedChoices(d)), localize),
        // The Actions it uses once it completes, paying nothing.
        uses: useRows(d),
        effectModes: ["all", "user", ...((d.draw && (d.draw.choiceId !== effectChoice?.entry.id)) ? [] : ["dice"])],
        // Teleports its user up to this many feet (Misty Step).
        teleport: { distance: d.teleport?.distance ?? null, withTargets: d.teleport?.withTargets === true,
            marks: textOf(d.teleport?.to?.marks), random: d.teleport?.to?.random === true, targetsOnly: d.teleport?.who === "targets" },
        // What it ends on its targets, beside a condition an effect row ends.
        ends: { spells: d.ends?.spells ?? "", tags: textOf(d.ends?.tags), statuses: textOf(d.ends?.statuses), concentration: d.ends?.concentration === true,
            summons: d.ends?.summons === true, areas: d.ends?.areas === true, fromSource: d.ends?.fromSource === true, summonedBy: textOf(d.ends?.summonedBy),
            ownAreas: Boolean(d.ends?.ownAreas), ownAreaTags: textOf(d.ends?.ownAreas), on: d.ends?.on ?? "",
            instead: d.ends?.instead?.addTime ? "addTime" : d.ends?.instead?.repeatSave ? "repeatSave" : "",
            addTime: d.ends?.instead?.addTime?.value ?? 1, addTimeUnits: d.ends?.instead?.addTime?.units ?? "minutes" },
        // Forced movement on a hit or a failed save (or, `onSuccess`, on a successful one); `toward` pulls.
        push: { distance: d.push?.distance ?? null, toward: d.push?.toward === true, maxSize: d.push?.maxSize ?? "",
            onSuccess: d.push?.on === "success", fromArea: Boolean(d.push?.from), half: d.push?.half === true,
            success: d.push?.success ?? null, failedBy: d.push?.failedBy?.by ?? null, failedDistance: d.push?.failedBy?.distance ?? null, up: d.push?.up ?? null, self: d.push?.self === true },
        // A reaction's damage dice rolled again: how many, or (`spent`) as many as the charges its user spends.
        reroll: { count: rerollCount ?? "", countReadOnly: rerollCount === null, spent: rerollSpent, damageTypes: textOf(d.rider?.rerollDamage?.damageTypes) },
        // Its own level (the slot it needs, or what a fixed level grows from), and the level it is cast at with no slot (`fixed`).
        slot: { level: slot ? (slot.fixed === null ? Math.min(...slot.levels) : (SCALE_KEYS.map(key => scaleOf(slot.entry, key)?.baseLevel).find(Number.isInteger)
                ?? slot.fixed)) : "", fixed: slot?.fixed ?? null, ...scaleFields(slot?.entry) },
        // A flat amount per level (`bonus`) has no field: shown read-only.
        upcastReadOnly: scaleReadOnly(slot?.scale ?? null),
        healingScaleReadOnly: scaleReadOnly(scaleOf(slot?.entry, "healing")),
        charges: { pool: charges?.pool ?? "", min: charges?.min ?? null, max: charges?.max ?? null, ...scaleFields(charges?.entry) },
        damage: damage.map(component => {
            const formula = formatFormula(component.expression);
            return { id: component.id ?? "", formula: formula ?? "", formulaReadOnly: formula === null,
                damageType: component.damageType ?? "", provenance: component.provenance ?? "",
                // The types its user chooses from when it is used ("acid, cold, fire"); empty for one fixed type.
                chooseFrom: (damageTypeChoiceOf(d.configuration, component.id)?.allowedDamageTypes ?? []).join(", ") };
        }),
        healing: (Array.isArray(d.healing) ? d.healing : []).map((component) => {
            const formula = formatFormula(component.expression);
            // Temporary Hit Points (False Life) rather than healing.
            return { id: component.id ?? "", formula: formula ?? "", formulaReadOnly: formula === null, temporary: component.healingType === "temporary",
                // The user is healed, whoever it targets.
                onUser: component.appliesTo === "source" };
        }),
        effects: (Array.isArray(d.effects) ? d.effects : []).map((effect) => ({
            id: effect.id ?? "",
            kind: effect.type === "effect" ? "effect" : (effect.type === "condition" || effect.conditionId ? "condition" : String(effect.type ?? "")),
            conditionId: effect.conditionId ?? "",
            levels: Math.abs(effect.levels ?? 1),
            // The effect whose end takes these levels with it, and which a rest leaves them to.
            owedTo: effect.metadata?.owedTo ?? "",
            // Ends the condition rather than applying it (Lesser Restoration); Exhaustion loses `levels` levels.
            removes: (effect.levels ?? 1) < 0,
            // Any condition or custom effect with an escape DC is a hold (the common Escape action rolls against it). The save's
            // own DC ("save": Entangle's) has no number to show, so it gets no field (a number input would submit it empty and drop it).
            // A removal row (Lesser Restoration) holds nothing, so it gets none either.
            escapes: ((effect.levels ?? 1) >= 0) && !["save", "none"].includes(effect.metadata?.escapeDC),
            escapeDC: effect.metadata?.escapeDC ?? null,
            // Its save repeated at the end (or start) of each of its creature's turns, ending it on a success (Hold Person).
            repeatSave: effect.repeatSave ?? "",
            concentration: effect.concentration === true,
            onFailedSave: isFailureOnly(effect.saveOutcomePolicy),
            onSuccessfulSave: isSuccessOnly(effect.saveOutcomePolicy),
            policyReadOnly: (effect.saveOutcomePolicy != null) && !isFailureOnly(effect.saveOutcomePolicy) && !isSuccessOnly(effect.saveOutcomePolicy),
            // On the user of the Action, whoever it targets.
            onUser: effect.appliesTo === "source",
            maxSize: effect.maxSize ?? "",
            endsWhen: endingKeys(endingsOf(effect)) ?? [],
            endsWhenReadOnly: endingKeys(endingsOf(effect)) === null,
            repeatOnDamage: effect.repeatOnDamage === true,
            // Several of it add up instead of the newest replacing the last.
            separate: effect.stack === "separate",
            // Used again while its user bears it, it ends.
            toggle: effect.toggle === true,
            // Given again, the one its giver gave before ends, on whoever has it.
            replaces: effect.replacesEarlier === true,
            // What it is known by ("curse"), for an Action that ends such effects.
            tags: textOf(effect.metadata?.tags),
            name: effect.name ?? "",
            // The Actions its creature can use while it lasts, each a copy of its own.
            actions: (Array.isArray(effect.grantedActions) ? effect.grantedActions : []).map((entry) => ({ name: String(entry?.name ?? ""), img: String(entry?.img ?? "") })),
            // What a rule or another effect's `owedTo` names it by.
            slug: effect.slug ?? "",
            // A ValueExpression (Quivering Palm's days by Monk level, a rolled 1d4 hours) has no number to show; it stays (below).
            durationValue: (typeof effect.duration?.value === "number") ? effect.duration.value : null,
            durationUnits: effect.duration?.units ?? "",
            expiry: effect.duration?.expiry ?? "",
            // A custom effect's own rules, as rule rows (rule-builder.mts).
            rules: rulesToRows(effect.ruleElements, { abilities })
        }))
    };
}
/**
 * Fold submitted builder values (`wildpath.builder.*`, expanded) into `stored`. Returns the new definition, or the
 * stored one unchanged when nothing changed; `errors` name the fields whose text could not be read (nothing else is
 * written then, so the sheet keeps the draft).
 */
export function builderToDefinition(submitted, stored, options = {}) {
    const model = definitionToBuilder(stored, options);
    const values = submitted ?? {};
    const sections = Object.keys(WRITERS).filter(section => (values[section] !== undefined)
        && differs(values[section], model[section]));
    if (!sections.length)
        return { changed: false, definition: stored, errors: [] };
    const next = clone(stored);
    const errors = [];
    for (const section of sections) {
        const writer = WRITERS[section];
        writer({ next, submitted: values[section], model: model[section], view: model, options, errors });
    }
    if (errors.length)
        return { changed: false, definition: stored, errors };
    if (!next.id && options.fallbackId)
        next.id = options.fallbackId;
    return { changed: true, definition: next, errors };
}
/** Field accessors over a submitted section: its value (or the model's), and whether the user changed it. */
function fields(submitted, model) {
    return {
        value: (field) => (submitted?.[field] !== undefined ? submitted[field] : model?.[field]),
        changed: (field) => (submitted?.[field] !== undefined) && differs(submitted[field], model?.[field])
    };
}
/** Read a formula field; a mistake is recorded against `field` and gives undefined. */
function readFormula(text, field, errors, options) {
    const result = parseFormula(String(text ?? ""), options);
    if (result.ok)
        return result.expression;
    errors.push({ field, key: result.key, data: result.data });
    return undefined;
}
const WRITERS = {
    basics({ next, submitted, model, view }) {
        const { value, changed } = fields(submitted, model);
        let tags = next.tags ?? [];
        for (const [field, tag] of Object.entries(TAG_FIELDS))
            if (changed(field))
                tags = [...tags.filter(each => each !== tag), ...(value(field) ? [tag] : [])];
        if (changed("school"))
            tags = [...tags.filter(tag => !isSchool(tag)), ...(value("school") ? [`school:${value("school")}`] : [])];
        if (changed("tags"))
            tags = [...new Set([...tags.filter(tag => !isFreeTag(tag)), ...listOf(value("tags"))])];
        next.tags = tags;
        if (changed("spellLists")) {
            const { spellLists: _lists, ...metadata } = next.metadata ?? {};
            const lists = listOf(value("spellLists"));
            next.metadata = { ...metadata, ...(lists.length ? { spellLists: lists } : {}) };
        }
        if (changed("followUp")) {
            const { followUp: _followUp, ...metadata } = next.metadata ?? {};
            next.metadata = { ...metadata, ...(value("followUp") ? { followUp: true } : {}) };
        }
        writeSpellLevel(next, view.slot.level, changed("cantrip"));
        if (changed("rest")) {
            if (value("rest"))
                next.rest = value("rest");
            else
                delete next.rest;
        }
    },
    sustain({ next, submitted, model }) {
        const { value } = fields(submitted, model);
        if (!value("concentration")) {
            next.concentration = null;
            return;
        }
        const kept = next.concentration?.duration?.value;
        // A ValueExpression has no field: left empty, it stays.
        next.concentration = { ...(next.concentration ?? {}), duration: { ...(next.concentration?.duration ?? {}),
                value: number(value("value")) ?? ((kept && (typeof kept === "object")) ? kept : 1), units: String(value("units") || "minutes") } };
    },
    requires({ next, submitted, model, view }) {
        if (view.requiresReadOnly)
            return;
        const { value } = fields(submitted, model);
        const condition = String(value("condition") ?? "").trim();
        next.requires = allOf([...(condition ? [{ hasCondition: condition }, ...(value("laterTurn") ? [notJustStarted(condition)] : [])] : []),
            ...(value("ownTurn") ? [clone(OWN_TURN)] : []), ...(value("hidden") ? [clone(HIDDEN_PLACE)] : []),
            ...(value("health") ? [HURT(value("health") === "damaged")] : []),
            ...((Number(value("stage")) >= 1) ? [{ itemStage: { atLeast: Math.trunc(Number(value("stage"))) } }] : [])]);
        // The stored reason explains the old requirement.
        if (next.metadata?.requiresReason === undefined)
            return;
        delete next.metadata.requiresReason;
        if (!Object.keys(next.metadata).length)
            delete next.metadata;
    },
    ends({ next, submitted, model }) {
        const { value, changed } = fields(submitted, model);
        const ends = { ...(next.ends ?? {}) };
        const set = (field, read) => {
            if (!changed(field))
                return;
            const result = read(value(field));
            if (result && !(Array.isArray(result) && !result.length))
                ends[field] = result;
            else
                delete ends[field];
        };
        set("spells", level => (level === "slot" ? level : number(level)));
        for (const field of ["tags", "statuses", "summonedBy"])
            set(field, listOf);
        for (const field of ["concentration", "summons", "areas", "fromSource"])
            set(field, Boolean);
        set("on", String);
        if (changed("ownAreas") || changed("ownAreaTags")) {
            if (value("ownAreas"))
                ends.ownAreas = listOf(value("ownAreaTags")).length ? listOf(value("ownAreaTags")) : true;
            else
                delete ends.ownAreas;
        }
        if (["instead", "addTime", "addTimeUnits"].some(changed)) {
            const instead = value("instead");
            if (instead === "addTime")
                ends.instead = { addTime: { value: Math.max(Math.trunc(number(value("addTime")) ?? 1), 1), units: String(value("addTimeUnits") || "minutes") } };
            else if (instead === "repeatSave")
                ends.instead = { repeatSave: true };
            else
                delete ends.instead;
        }
        // Whose save, whose effects, which summons and what happens instead say nothing alone.
        next.ends = Object.keys(ends).some(key => !["on", "fromSource", "summonedBy", "instead"].includes(key)) ? ends : null;
    },
    longUse({ next, submitted, model }) {
        const { value } = fields(submitted, model);
        const time = Math.trunc(number(value("value")) ?? 0);
        next.longUse = time > 0 ? { value: time, units: String(value("units") || "minutes") } : null;
    },
    sequence({ next, submitted, model, view }) {
        const { value, changed } = fields(submitted, model);
        next.replacesAttack = Boolean(value("replacesAttack"));
        next.attunement = (value("attunement") === "attuned") ? "" : String(value("attunement"));
        if (!view.controllerCostsReadOnly && (changed("controllerPool") || changed("controllerAmount"))) {
            const capability = String(value("controllerPool") ?? "").trim();
            next.controllerCosts = capability ? { allOf: [{ capability, amount: Math.max(1, Math.trunc(number(value("controllerAmount")) ?? 1)) }] } : {};
        }
    },
    outcome({ next, submitted, model }) {
        const { value, changed } = fields(submitted, model);
        for (const field of ["stabilize", "counters"])
            if (changed(field)) {
                if (value(field))
                    next[field] = true;
                else
                    delete next[field];
            }
    },
    costs({ next, submitted, view }) {
        if (view.costsReadOnly)
            return;
        const stored = costGroups(next.costs).flat();
        const rows = rowsOf(submitted).map((row, index) => {
            const base = { ...(stored[index] ?? {}) };
            base.capability = String(row.capability ?? base.capability ?? "action").trim() || "action";
            base.amount = number(row.amount) ?? base.amount ?? 1;
            return { option: Math.max(1, Math.trunc(number(row.option) ?? 1)), base };
        });
        const options = [...new Set(rows.map(row => row.option))].sort((a, b) => a - b);
        next.costs = withCostGroups(next.costs, options.map(option => rows.filter(row => row.option === option).map(row => row.base)));
    },
    summon({ next, submitted, model, view, options, errors }) {
        if (view.summonReadOnly)
            return;
        const { value, changed } = fields(submitted, model);
        const creatures = view.summonedReadOnly ? null : rowsOf(value("creatures")).map(String);
        if (creatures && !creatures.length) {
            dropCreatureChoice(next, next.summon);
            next.summon = null;
            return;
        }
        let summon = { ...(next.summon ?? {}), count: next.summon?.count ?? 1 };
        if (creatures && changed("creatures")) {
            summon = withCreatures(next, summon, "actorRef", creatures, { id: "summon-creature", label: "WILDPATH.BUILDER.Summon.Choice", nameOf: options.nameOf });
            if (summon.counts)
                summon.counts = summon.counts.filter((entry) => creatures.includes(entry?.actorRef));
        }
        const set = (key, content) => {
            if ((content === null) || (content === undefined) || (content === false) || (content === ""))
                delete summon[key];
            else
                summon[key] = content;
        };
        const formula = (field, dice = true) => readFormula(value(field), `summon.${field}`, errors, { dice, abilities: options.abilities ?? null, variables: CAST_LEVEL });
        // A number, or a formula each creature has as its own count.
        const count = String(value("count") ?? "").trim();
        if (creatures && !view.summonCountReadOnly && (changed("count") || (changed("creatures") && summon.counts))) {
            const expression = count ? formula("count", false) : null;
            const fixed = !expression ? 1 : (expression.type === "constant") ? Number(expression.value) : null;
            summon.count = Math.min(20, Math.max(1, Math.trunc(fixed ?? 1)));
            set("counts", (fixed === null) && creatures.map(actorRef => ({ actorRef, count: expression })));
        }
        if (changed("rounds")) {
            const expression = String(value("rounds") ?? "").trim() ? formula("rounds") : null;
            const fixed = (expression?.type === "constant") ? Math.trunc(Number(expression.value)) : null;
            set("rounds", (fixed === null) ? expression : (fixed >= 1) && fixed);
        }
        for (const field of ["concentration", "uncontrolled", "leavesAtDeath"])
            if (changed(field))
                set(field, Boolean(value(field)));
        if (changed("initiative"))
            set("initiative", value("initiative"));
        if (changed("commanded"))
            set("controllerCosts", Boolean(value("commanded")) && clone(COMMANDED));
        for (const field of ["limit", "fades"])
            if (changed(field))
                set(field, Math.max(0, Math.trunc(number(value(field)) ?? 0)) || null);
        if (changed("matchAttacks") || changed("matchSaves")) {
            const match = { ...(summon.match ?? {}) };
            for (const [field, key] of [["matchAttacks", "attacks"], ["matchSaves", "saves"]])
                if (changed(field)) {
                    if (value(field))
                        match[key] = true;
                    else
                        delete match[key];
                }
            set("match", (match.attacks || match.saves) && match);
        }
        if (["ends", "far", "placeFar"].some(changed) && !view.summonEndingsReadOnly) {
            const endings = [...rowsOf(value("ends")), ...SUMMON_DISTANCES.flatMap(([field, when]) => ((number(value(field)) ?? 0) > 0 ? [{ when, feet: number(value(field)) }] : []))];
            set("endsWhen", (endings.length > 1) ? endings : endings[0]);
        }
        if (SUMMON_BONUSES.some(changed)) {
            const bonuses = { ...(summon.bonuses ?? {}) };
            for (const key of SUMMON_BONUSES)
                if (changed(key)) {
                    const expression = String(value(key) ?? "").trim() ? formula(key, key.endsWith("Damage")) : null;
                    if (expression)
                        bonuses[key] = expression;
                    else
                        delete bonuses[key];
                }
            set("bonuses", Boolean(Object.keys(bonuses).length) && bonuses);
        }
        if (submitted.rules !== undefined) {
            const rules = rowsToRules(submitted.rules, summon.rules ?? [], { field: "summon.rules", abilities: options.abilities ?? null, label: next.label ?? null });
            errors.push(...rules.errors);
            if (rules.changed)
                set("rules", rules.ruleElements.length ? rules.ruleElements : null);
        }
        next.summon = summon;
    },
    transform({ next, submitted, model, view, options }) {
        const { value, changed } = fields(submitted, model);
        const into = String(value("into") ?? "");
        const stored = next.transform ?? null;
        if (into !== "form")
            dropCreatureChoice(next, stored);
        if (!into || (into === "revert")) {
            next.transform = into ? { ...(stored?.revert ? stored : {}), revert: true } : null;
            return;
        }
        const { revert: _revert, formFrom: _from, ...kept } = stored ?? {};
        let transform = kept;
        if (into === "target") {
            // It is one body: no list, no other targets and no limit to hold it to.
            for (const key of ["formRef", "choiceId", "targets", "limits"])
                delete transform[key];
            transform.formFrom = "target";
        }
        else {
            // Trading places is for a target's body.
            delete transform.inPlace;
            if (!view.formsReadOnly && (changed("forms") || changed("into"))) {
                transform = withCreatures(next, transform, "formRef", rowsOf(value("forms")).map(String), { id: "form", label: "WILDPATH.BUILDER.Transform.Choice", nameOf: options.nameOf });
            }
        }
        const set = (key, content) => {
            if (content)
                transform[key] = content;
            else
                delete transform[key];
        };
        for (const field of ["targets", "keepsSpellcasting", "concentration"])
            if (changed(field) && !((field === "targets") && (into === "target")))
                set(field, Boolean(value(field)));
        for (const field of ["takes", "keepItemTypes", "copies"])
            if (changed(field))
                transform[field] = [...rowsOf(value(field))];
        if (changed("status"))
            set("status", String(value("status") ?? "").trim());
        if (changed("hitPoints") || changed("into")) {
            const mode = String(value("hitPoints") ?? "");
            for (const key of ["temporaryHealth", "untilTemporaryHealthLost", "hitPoints"])
                delete transform[key];
            if (into === "target")
                set("hitPoints", (mode === "form") && mode);
            else if (mode.startsWith("temporary"))
                Object.assign(transform, { temporaryHealth: "form" }, (mode === "temporaryKept") ? { untilTemporaryHealthLost: false } : {});
            else
                set("hitPoints", (mode === "fresh") && mode);
        }
        if ((changed("value") || changed("units")) && !view.transformTimeReadOnly) {
            const time = number(value("value")) ?? 0;
            set("duration", (time > 0) && { ...(transform.duration ?? {}), value: time, units: String(value("units") || "hours") });
        }
        if ((changed("limit") || changed("challenge")) && !view.transformLimitReadOnly && (into === "form")) {
            const limit = value("limit");
            set("limits", limit && { ...(transform.limits ?? {}), challenge: (limit === "self") ? limit : Math.max(0, number(value("challenge")) ?? 1) });
        }
        next.transform = transform;
    },
    grants({ next, submitted, model, view, options, errors }) {
        if (view.grantsReadOnly)
            return;
        const { value, changed } = fields(submitted, model);
        const items = changed("items") ? rowsOf(value("items")).map(String).filter(Boolean) : (next.grantItems?.items ?? []);
        if (!items.length) {
            next.grantItems = null;
            return;
        }
        const { quantity: stored, lasts: _lasts, replaces: _replaces, ...kept } = next.grantItems ?? {};
        // A number, or a formula ("1d4"). One the field can't show stays while it is left empty.
        const text = String(value("quantity") ?? "").trim();
        const quantity = !changed("quantity") ? stored : !text ? undefined : /^\d+$/.test(text) ? Math.max(1, Number(text))
            : readFormula(text, "grants.quantity", errors, { abilities: options.abilities ?? null });
        const lasts = String(value("lasts") ?? "");
        next.grantItems = { ...kept, items, ...((quantity != null) ? { quantity } : {}),
            ...((lasts === "time") ? { lasts: { value: Math.max(1, Math.trunc(number(value("value")) ?? 1)), units: String(value("units") || "hours") } } : lasts ? { lasts: { until: lasts } } : {}),
            ...(value("replaces") ? { replaces: true } : {}) };
    },
    teleport({ next, submitted, model }) {
        const { value } = fields(submitted, model);
        const distance = number(value("distance"));
        const marks = listOf(value("marks"));
        if (!marks.length && (!distance || (distance <= 0))) {
            next.teleport = null;
            return;
        }
        // A marked place wins over a distance: it is one or the other.
        const { distance: _distance, to: _to, who: _who, withTargets: _withTargets, ...kept } = next.teleport ?? {};
        const targetsOnly = Boolean(marks.length && value("targetsOnly"));
        next.teleport = { ...kept, ...(marks.length ? { to: { marks, ...(value("random") ? { random: true } : {}) } } : { distance }),
            ...(targetsOnly ? { who: "targets" } : {}), ...((value("withTargets") && !targetsOnly) ? { withTargets: true } : {}) };
    },
    push({ next, submitted, model }) {
        const { value } = fields(submitted, model);
        const distance = number(value("distance"));
        // A push out of an area (`out`, a Builder gap) has no distance: it is kept, with the fields the Builder edits.
        const [success, by, further, up] = ["success", "failedBy", "failedDistance", "up"].map(field => number(value(field)));
        if (!distance && !next.push?.out && !(success || up || (by && further))) {
            next.push = null;
            return;
        }
        const push = { ...(next.push ?? {}), ...(distance ? { distance } : {}) };
        if (!distance)
            delete push.distance;
        if (value("toward"))
            push.toward = true;
        else
            delete push.toward;
        if (value("maxSize"))
            push.maxSize = String(value("maxSize"));
        else
            delete push.maxSize;
        if (value("onSuccess"))
            push.on = "success";
        else
            delete push.on;
        if (value("fromArea"))
            push.from ??= "area";
        else
            delete push.from;
        // Without a save nobody succeeds or fails by a number.
        const saved = Boolean(next.save) && !push.choose && (push.on !== "success");
        if (saved && !push.on && success)
            push.success = success;
        else
            delete push.success;
        if (saved && by && further)
            push.failedBy = { by, distance: further };
        else
            delete push.failedBy;
        if (up && !["choose", "out"].some(key => push[key]))
            push.up = up;
        else
            delete push.up;
        // Half as far on a success only when a failure is what pushes.
        if (value("half") && !push.on && !push.success)
            push.half = true;
        else
            delete push.half;
        // Its own user moves, whatever its size and wherever the area is.
        if (value("self") && !["choose", "thrown", "out"].some(key => push[key])) {
            push.self = true;
            for (const key of ["maxSize", "from", "half", "success", "failedBy", "up"])
                delete push[key];
        }
        else
            delete push.self;
        next.push = push;
    },
    reroll({ next, submitted, model, errors, options }) {
        const { value, changed } = fields(submitted, model);
        const { rerollDamage: stored, ...rider } = next.rider ?? {};
        const charges = chargeChoice(next.configuration);
        const text = String(value("count") ?? "").trim();
        let count = stored?.count ?? null;
        if (charges && value("spent")) {
            count = chargesToken(charges.entry);
            const effects = charges.entry.effects ?? [];
            if (!effects.some(effect => effect?.type === "bindChoice"))
                next.configuration = next.configuration
                    .map((entry) => (entry === charges.entry ? { ...entry, effects: [...effects, { type: "bindChoice" }] } : entry));
        }
        else if (changed("count") || changed("spent")) {
            const expression = text ? readFormula(text, "reroll.count", errors, { dice: false, abilities: options.abilities ?? null }) : null;
            if (expression === undefined)
                return;
            const least = (expression?.type === "constant") ? Math.trunc(Number(expression.value)) : null;
            count = (least === null) ? expression : (least >= 1) ? least : null;
        }
        const types = listOf(value("damageTypes"));
        const written = (count === null) ? rider : { ...rider, rerollDamage: { ...(stored ?? {}), count, ...(types.length ? { damageTypes: types } : {}) } };
        if (!types.length && written.rerollDamage)
            delete written.rerollDamage.damageTypes;
        next.rider = Object.keys(written).length ? written : null;
        // Its binding goes once nothing reads it.
        if (charges && changed("spent") && !value("spent") && !JSON.stringify(next).includes(chargesToken(charges.entry))) {
            next.configuration = next.configuration.map((entry) => (entry === charges.entry
                ? { ...entry, effects: (entry.effects ?? []).filter((effect) => effect?.type !== "bindChoice") } : entry));
        }
    },
    restores({ next, submitted, model, errors, options }) {
        const stored = next.restores ?? [];
        next.restores = rowsOf(submitted).map((row, index) => {
            const { value, changed } = fields(row, model[index] ?? {});
            const entry = { amount: 1, ...(stored[index] ?? {}), resourceId: String(row.resourceId ?? stored[index]?.resourceId ?? "").trim() };
            if (changed("amount") && !model[index]?.amountReadOnly) {
                // A number, or a formula worked out as it is used.
                delete entry.amountExpression;
                entry.amount = 1;
                const text = String(value("amount") ?? "").trim();
                const expression = text ? readFormula(text, `restores.${index}.formula`, errors, { abilities: options.abilities ?? null }) : null;
                if (expression?.type === "constant")
                    entry.amount = Math.max(1, Math.trunc(Number(expression.value)));
                else if (expression)
                    entry.amountExpression = expression;
            }
            if (value("refuseWhenFull"))
                entry.refuseWhenFull = true;
            else
                delete entry.refuseWhenFull;
            return entry;
        });
    },
    targetPools({ next, submitted, model, errors, options }) {
        const stored = next.targetPools ?? [];
        next.targetPools = rowsOf(submitted).map((row, index) => {
            const { value, changed } = fields(row, model[index] ?? {});
            const entry = { amount: 1, ...(stored[index] ?? {}), resourceId: String(row.resourceId ?? stored[index]?.resourceId ?? "").trim() };
            if (changed("amount") && !model[index]?.amountReadOnly) {
                delete entry.amountExpression;
                entry.amount = 1;
                const text = String(value("amount") ?? "").trim();
                const all = text.toLowerCase() === "all";
                const expression = (text && !all) ? readFormula(text, `targetPools.${index}.formula`, errors, { abilities: options.abilities ?? null }) : null;
                if (all)
                    entry.amount = "all";
                else if (expression?.type === "constant")
                    entry.amount = Math.max(1, Math.trunc(Number(expression.value)));
                else if (expression)
                    entry.amountExpression = expression;
            }
            const level = Math.trunc(Number(value("maxLevel")) || 0);
            for (const [key, kept] of [["takes", value("takes") ? true : null], ["maxLevel", (level > 0) ? level : null],
                ["on", changed("on") ? ((value("on") === "success") ? "success" : null) : entry.on ?? null]]) {
                if (kept === null)
                    delete entry[key];
                else
                    entry[key] = kept;
            }
            return entry;
        });
    },
    range({ next, submitted, model }) {
        const { value } = fields(submitted, model);
        const type = String(value("type") ?? "");
        if (!type) {
            next.range = null;
            return;
        }
        const range = { ...(next.range ?? {}), type };
        const distance = number(value("distance"));
        delete range.distance;
        delete range.normal;
        delete range.long;
        if (["touch", "reach"].includes(type))
            range.distance = { ...(next.range?.distance ?? {}), value: distance ?? 5, unit: "ft" };
        else if (type === "ranged") {
            range.normal = { ...(next.range?.normal ?? {}), value: distance ?? 60, unit: "ft" };
            const long = number(value("long"));
            if (long)
                range.long = { ...(next.range?.long ?? {}), value: long, unit: "ft" };
        }
        next.range = range;
    },
    targets({ next, submitted, model, view }) {
        const { value, changed } = fields(submitted, model);
        const type = String(value("type") ?? "");
        if (!type) {
            next.targeting = null;
            return;
        }
        const targeting = { ...(next.targeting ?? {}), type };
        if (type === "single")
            Object.assign(targeting, { required: true, count: 1 });
        else if (type === "multiple") {
            targeting.required = true;
            if (changed("count") || (targeting.count == null))
                targeting.count = number(value("count")) ?? 2;
            if (changed("atLeast")) {
                const least = Math.trunc(number(value("atLeast")) ?? 0);
                setRefinement(targeting, "minSelections", least >= 1 ? least : null);
            }
        }
        else {
            delete targeting.required;
            delete targeting.count;
        }
        if (changed("choose"))
            setRefinement(targeting, "requiresSelection", value("choose") ? true : null);
        for (const field of ["notHostile", "notSelf", "selfIfNone", "repeatable", "maxSize", "sourceCondition"])
            if (changed(field)) {
                if (value(field))
                    targeting[field] = value(field);
                else
                    delete targeting[field];
            }
        if ((changed("seen") || changed("creatureTypes") || changed("alignments")) && !view.eligibleReadOnly) {
            const picked = [["creatureTypes", TYPE_PATH], ["alignments", ALIGNMENT_PATH]]
                .map(([key, path]) => [path, rowsOf(value(key))]).filter(([, values]) => values.length);
            const eligible = allOf([...(value("seen") ? [clone(SEEN)] : []), ...picked.map(([path, values]) => oneOfAt(path, values))]);
            if (eligible)
                targeting.eligible = eligible;
            else
                delete targeting.eligible;
        }
        next.targeting = targeting;
        // Area targeting needs an area; an Action that stops targeting one keeps its area (and any lasting triggers).
        if ((type === "area") && !next.area)
            next.area = { shape: "radial", size: { value: 10, unit: "ft" } };
    },
    area({ next, submitted, model, view }) {
        const { value, changed } = fields(submitted, model);
        const area = { ...(next.area ?? {}) };
        area.shape = String(value("shape") || "radial");
        const sized = area.size?.value;
        area.size = { ...(area.size ?? {}), value: number(value("size")) ?? (((sized != null) && (typeof sized === "object")) ? sized : 10),
            unit: area.size?.unit ?? "ft" };
        if (area.shape === "line")
            area.width = { ...(area.width ?? {}), value: number(value("width")) ?? 5, unit: area.width?.unit ?? "ft" };
        // A ring's or a wall's width has no field: it stays while its shape does.
        else if (changed("shape"))
            delete area.width;
        // A cylinder's or a wall's height (negative: it reaches down).
        const height = number(value("height"));
        if (height === null)
            delete area.height;
        else
            area.height = { ...(area.height ?? {}), value: height, unit: area.height?.unit ?? "ft" };
        if (value("lasting")) {
            const rounds = number(value("rounds"));
            // A ValueExpression of rounds has no field: left empty, it stays.
            const kept = area.persistence?.duration?.value;
            const expressed = ((rounds === null) && !value("until") && kept && (typeof kept === "object")) ? kept : null;
            area.persistence = { oncePerTurn: true, triggers: [], ...(area.persistence ?? {}),
                // Counted in rounds, or in its user's turns.
                duration: { ...(area.persistence?.duration ?? {}), unit: String(value("until") || "round"),
                    value: expressed ?? Math.max(1, Math.trunc(rounds ?? (value("until") ? 1 : 10))) },
                concentration: Boolean(value("concentration")) };
            const set = (key, content) => {
                if (content)
                    area.persistence[key] = content;
                else
                    delete area.persistence[key];
            };
            for (const field of ["obscures", "affects", "surface"])
                if (changed(field))
                    set(field, value(field));
            if (changed("difficult"))
                set("difficultTerrain", value("difficult") && { types: [] });
            // Each foot costs that many; the usual 2 is not stored.
            if (area.persistence.difficultTerrain && changed("difficultCost")) {
                const { cost: _cost, ...terrain } = area.persistence.difficultTerrain;
                const cost = Math.trunc(number(value("difficultCost")) ?? 2);
                area.persistence.difficultTerrain = { ...terrain, ...((cost > 2) ? { cost } : {}) };
            }
            if (changed("replaces"))
                set("replacesEarlier", Boolean(value("replaces")));
            if (changed("beyond"))
                set("endsBeyond", Math.max(0, number(value("beyond")) ?? 0));
            if (changed("ends")) {
                const ends = rowsOf(value("ends"));
                set("endsWhen", (ends.length > 1) ? [...ends] : ends[0]);
            }
            if (changed("blocks"))
                set("blocks", rowsOf(value("blocks")).length && [...rowsOf(value("blocks"))]);
            if (changed("endedBy") && !view.endedByReadOnly) {
                const tags = listOf(value("endedBy"));
                set("endsWhenReached", tags.length && [{ actions: { tagsAny: tags } }]);
            }
            if (changed("hidden"))
                set("hidden", Boolean(value("hidden")));
            // Only a placed area can be hidden: one around a creature or on an object is seen with it.
            if ((area.shape === "emanation") || area.persistence.onObject)
                delete area.persistence.hidden;
        }
        else
            delete area.persistence;
        next.area = area;
    },
    triggers({ next, submitted, model, options, errors }) {
        const persistence = next.area?.persistence ?? null;
        if (!persistence)
            return;
        const stored = persistence.triggers ?? [];
        persistence.triggers = rowsOf(submitted).map((row, index) => {
            const view = model[index] ?? triggerRow(null, options);
            const { value, changed } = fields(row, view);
            const trigger = { ...(stored[index] ?? {}) };
            if (changed("events"))
                trigger.on = [...rowsOf(value("events"))];
            for (const [field, content] of [["once", value("once") || null], ["per", number(value("per"))]])
                if (changed(field)) {
                    if (content)
                        trigger[field] = content;
                    else
                        delete trigger[field];
                }
            if (!["formula", "damageType", "save", "dc", "onSuccess", "condition"].some(changed))
                return trigger;
            // Its box is hidden until there is a save, so a new save's value is only what the row sent.
            const onSuccess = (value("save") && !view.save) ? row.onSuccess : value("onSuccess");
            trigger.action = triggerAction({ next, view, value, changed, onSuccess, options, action: trigger.action ?? null,
                fail: (field, error) => errors.push({ ...error, field: `triggers.${index}.${field}` }) });
            return trigger;
        });
    },
    roll({ next, submitted, model, options, errors }) {
        const { value, changed } = fields(submitted, model);
        const kind = String(value("kind") ?? "none");
        if ((kind === "mixed") || (model.kind === "mixed"))
            return;
        const whole = (field) => { const typed = number(value(field)); return (typed === null) ? null : Math.trunc(typed); };
        if (changed("dcBonus")) {
            if (whole("dcBonus") === null)
                delete next.spellDcBonus;
            else
                next.spellDcBonus = whole("dcBonus");
        }
        const kindChanged = changed("kind");
        const set = (field) => kindChanged || changed(field);
        const spell = (next.tags ?? []).includes("spell");
        for (const other of ["attack", "save", "check"])
            if (other !== kind)
                next[other] = null;
        // Only an attack spends ammunition.
        if (kindChanged && (kind !== "attack") && next.ammunition)
            next.ammunition = null;
        // Without a save there is no outcome to wait for: an effect still waiting for one fails the whole Action.
        if (kindChanged && (model.kind === "save"))
            for (const key of ["damage", "effects"])
                if (next[key]) {
                    next[key] = next[key].map(({ saveOutcomePolicy: _policy, savePolicy: _alias, ...entry }) => entry);
                }
        if (kindChanged && next.targetPools)
            next.targetPools = next.targetPools.map(({ on: _on, ...entry }) => entry);
        if (kind === "attack") {
            // A new attack is one the creature is proficient with, as most are; the checkbox turns it off.
            const attack = (kindChanged || !next.attack) ? { type: "melee", statistic: spell ? "spell" : "weapon", defenseKey: "ac", proficient: true }
                : { ...next.attack };
            if (changed("proficient")) {
                if (value("proficient"))
                    attack.proficient = true;
                else
                    delete attack.proficient;
            }
            if (changed("fixedBonus")) {
                if (whole("fixedBonus") === null)
                    delete attack.fixedBonus;
                else
                    attack.fixedBonus = whole("fixedBonus");
            }
            if (set("attackType"))
                attack.type = value("attackType") || "melee";
            if (changed("statistic"))
                attack.statistic = value("statistic") || "weapon";
            for (const [field, property] of Object.entries(ATTACK_PROPERTIES))
                if (set(field)) {
                    const properties = (attack.properties ?? []).filter((each) => each !== property);
                    if (value(field))
                        properties.push(property);
                    if (properties.length)
                        attack.properties = properties;
                    else
                        delete attack.properties;
                }
            if (changed("ammunition"))
                next.ammunition = String(value("ammunition") ?? "").trim() || null;
            if (changed("ability") || changed("abilityOr")) {
                // Automatic is no ability to be better than, so it stands alone.
                const abilities = value("ability") ? [...new Set([value("ability"), value("abilityOr")].filter(Boolean))] : [];
                if (abilities.length)
                    attack.ability = (abilities.length > 1) ? abilities : abilities[0];
                else
                    delete attack.ability;
            }
            if (["weaponCategory", "weaponBase", "mastery"].some(changed)) {
                const weapon = { ...(attack.weapon ?? {}) };
                for (const [field, key] of [["weaponCategory", "category"], ["weaponBase", "base"], ["mastery", "mastery"]]) {
                    const text = String(value(field) ?? "").trim().toLowerCase();
                    if (text)
                        weapon[key] = text;
                    else
                        delete weapon[key];
                }
                if (Object.keys(weapon).length)
                    attack.weapon = weapon;
                else
                    delete attack.weapon;
            }
            next.attack = attack;
            return;
        }
        if ((kind === "save") || (kind === "check")) {
            const roll = (kindChanged || !next[kind]) ? {} : { ...next[kind] };
            if (kind === "save") {
                if (set("saveAbility")) {
                    const picked = String(value("saveAbility") || options.abilities?.[0] || "agility");
                    const check = picked.startsWith("check:") ? picked.slice("check:".length) : null;
                    // What only a save, or only a check, has leaves with it.
                    for (const key of check ? ["ability", "abilities", "saveKey", "rollModes", "rollOutcomes"] : ["check"])
                        delete roll[key];
                    if (check)
                        roll.check = [check];
                    else
                        roll.ability = picked;
                }
            }
            else {
                // Blank: the skill's own ability (a skill-only check keeps no ability).
                if (set("checkAbility")) {
                    if (value("checkAbility"))
                        roll.ability = String(value("checkAbility"));
                    else if (roll.skill || roll.skills || value("checkSkill"))
                        delete roll.ability;
                    else
                        roll.ability = options.abilities?.[0] || "might";
                }
                if (set("checkSkill")) {
                    if (value("checkSkill"))
                        roll.skill = String(value("checkSkill")).trim();
                    else
                        delete roll.skill;
                }
                if (set("checkTool")) {
                    if (value("checkTool"))
                        roll.tool = String(value("checkTool")).trim();
                    else
                        delete roll.tool;
                }
                if (changed("contest")) {
                    const skills = listOf(value("contest")).map(skill => skill.toLowerCase().replace(/\s+/gu, "-"));
                    if (skills.length)
                        roll.contest = { ...(roll.contest ?? {}), skills };
                    else
                        delete roll.contest;
                }
                if (roll.contest && set("contestTie")) {
                    const { tie: _tie, ...contest } = roll.contest;
                    roll.contest = { ...contest, ...((value("contestTie") === "opponent") ? {} : { tie: value("contestTie") }) };
                }
            }
            // A contest's DC is its target's own roll; without one any more, it needs a DC again.
            if (roll.contest)
                delete roll.dc;
            else if (set("dc") || !roll.dc) {
                // An empty DC becomes a valid default: a spell's save DC, or 13.
                const text = String(value("dc") ?? "").trim() || (spell ? "8 + prof + spellmod" : "13");
                // A check's own: a number of its target ("target ac", "target passive perception").
                const against = (kind === "check") ? /^target (ac|passive [\w-]+)$/iu.exec(text)?.[1]?.toLowerCase().replace(" ", ".") : null;
                const expression = against ? null : readFormula(text, "roll.dc", errors, { dice: false, abilities: options.abilities ?? null });
                if (against || expression) {
                    const dc = { ...(roll.dc && typeof roll.dc === "object" ? roll.dc : {}) };
                    delete dc.value;
                    delete dc.dc;
                    delete dc.valueExpression;
                    delete dc.expression;
                    delete dc.against;
                    if (against)
                        dc.against = against;
                    else if (expression.type === "constant")
                        dc.value = expression.value;
                    else
                        dc.valueExpression = expression;
                    roll.dc = dc;
                }
            }
            next[kind] = roll;
            if ((kind === "save") && changed("onSuccess") && (value("onSuccess") !== "mixed")) {
                const success = String(value("onSuccess"));
                next.damage = (next.damage ?? []).map((component) => {
                    const { saveOutcomePolicy, savePolicy, ...rest } = component;
                    const policy = saveOutcomePolicy ?? savePolicy;
                    if (success === "full")
                        return rest;
                    return { ...rest, saveOutcomePolicy: { ...(policy && typeof policy === "object" ? policy : { failure: "full" }), success } };
                });
            }
            // A save that just appeared counts: it halves the damage unless the form says otherwise, and an effect needs it failed.
            if ((kind === "save") && kindChanged) {
                const unsaved = (entry) => !entry.saveOutcomePolicy && !entry.savePolicy;
                if (submitted.onSuccess === undefined)
                    next.damage = (next.damage ?? []).map((component) => (unsaved(component)
                        ? { ...component, saveOutcomePolicy: { success: "half", failure: "full" } } : component));
                next.effects = (next.effects ?? []).map((effect) => (unsaved(effect) ? { ...effect, saveOutcomePolicy: "failure" } : effect));
            }
        }
    },
    /**
     * A spell slot of the chosen level or higher pays for it, or it is cast at a `fixed` level with none; each level above
     * its own adds what its scaling says.
     */
    slot(context) {
        const { next, submitted, model } = context;
        const { value, changed } = fields(submitted, model);
        const levelOf = (field) => Math.min(9, Math.max(0, Math.trunc(number(value(field)) ?? 0)));
        const fixed = levelOf("fixed");
        // A fixed level below the spell's own cannot be: its own level is then that one.
        const level = fixed ? Math.min(levelOf("level") || fixed, fixed) : levelOf("level");
        const configuration = [...(next.configuration ?? [])];
        const found = spellSlotChoice(configuration);
        if (!level) {
            if (found)
                configuration.splice(found.index, 1);
            next.configuration = configuration;
            return;
        }
        const id = found?.entry.id ?? "spell-slot";
        const kept = found && (Boolean(found.fixed) === Boolean(fixed)) ? found.entry : null;
        const entry = { ...(kept ?? { id, type: fixed ? "option" : "resource", label: fixed ? "WILDPATH.PROMPT.CastLevel" : "WILDPATH.BUILDER.SpellSlot",
                required: true, ...(fixed ? { fromCast: true } : {}), effects: found?.entry.effects ?? [] }) };
        if (fixed) {
            if (!kept || changed("fixed"))
                entry.options = [{ id: `level-${fixed}`, label: String(fixed), value: fixed, metadata: { castingLevel: fixed } }];
        }
        else if (!kept || changed("level")) {
            const levels = Array.from({ length: 10 - level }, (_, offset) => level + offset);
            entry.cost = { anyOf: levels.map(each => [{ capability: `spell-slot.${each}`, amount: 1 }]) };
            entry.levelByResourceId = Object.fromEntries(levels.map(each => [`spell-slot.${each}`, each]));
        }
        entry.effects = writeScales(entry, { ...context, section: "slot", base: level });
        writeSpellLevel(next, level, changed("level"));
        configuration[found ? found.index : configuration.length] = entry;
        next.configuration = configuration;
    },
    /** Charges its user chooses to spend, each above the least adding what its scaling says. */
    charges(context) {
        const { next, submitted, model } = context;
        const { value } = fields(submitted, model);
        const configuration = [...(next.configuration ?? [])];
        const found = chargeChoice(configuration);
        const others = configuration.filter(entry => entry !== found?.entry);
        const pool = String(value("pool") ?? "").trim();
        if (!pool) {
            next.configuration = others;
            // As many dice as charges spent, with none to spend: one.
            if (found && (next.rider?.rerollDamage?.count === chargesToken(found.entry)))
                next.rider = { ...next.rider,
                    rerollDamage: { ...next.rider.rerollDamage, count: 1 } };
            return;
        }
        // shortcut: at most 20 options; raise it when an item spends more at once.
        const min = Math.min(20, Math.max(1, Math.trunc(number(value("min")) ?? 1)));
        const max = Math.min(20, Math.max(min, Math.trunc(number(value("max")) ?? min)));
        const entry = { ...(found?.entry ?? { id: "charges", type: "option", label: "WILDPATH.BUILDER.Charges.Label", required: true }),
            options: Array.from({ length: max - min + 1 }, (_, offset) => min + offset).map(amount => ({ id: `charges-${amount}`, label: String(amount), value: amount,
                effects: [{ type: "add-cost", cost: { allOf: [{ capability: pool, amount }] } }] })) };
        entry.effects = writeScales(entry, { ...context, section: "charges", base: min });
        next.configuration = found ? configuration.map(each => (each === found.entry ? entry : each)) : [...others, entry];
    },
    damage({ next, submitted, model, options, errors }) {
        const stored = new Map((next.damage ?? []).map((component) => [component.id, component]));
        next.damage = rowsOf(submitted).map((row, index) => {
            const modelRow = model.find(entry => entry.id === row.id) ?? null;
            const changed = (field) => (row[field] !== undefined) && (!modelRow || differs(row[field], modelRow[field]));
            const component = { ...(stored.get(row.id) ?? { id: row.id || `damage-${index + 1}` }) };
            if (changed("formula")) {
                const expression = readFormula(row.formula, `damage.${index}.formula`, errors, { abilities: options.abilities ?? null });
                if (expression)
                    component.expression = expression;
            }
            if (changed("damageType"))
                component.damageType = String(row.damageType || "untyped").trim().toLowerCase();
            if (changed("provenance"))
                component.provenance = row.provenance || "additional";
            if (changed("chooseFrom")) {
                const types = String(row.chooseFrom ?? "").split(",").map(type => type.trim().toLowerCase()).filter(Boolean);
                const existing = damageTypeChoiceOf(next.configuration, component.id);
                const others = (next.configuration ?? []).filter((entry) => entry !== existing);
                const id = existing?.id ?? `damage-type-${component.id}`;
                next.configuration = types.length > 1 ? [...others, { ...(existing ?? {}), id, type: "damage-type", label: existing?.label ?? "Damage type",
                        required: true, allowedDamageTypes: types, effects: [{ type: "replaceDamageType", componentIds: [component.id], damageTypeChoiceId: id }] }]
                    : others;
            }
            return component;
        });
    },
    healing({ next, submitted, model, options, errors }) {
        const stored = new Map((next.healing ?? []).map((component) => [component.id, component]));
        next.healing = rowsOf(submitted).map((row, index) => {
            const modelRow = model.find(entry => entry.id === row.id) ?? null;
            const component = { ...(stored.get(row.id) ?? { id: row.id || `healing-${index + 1}`, healingType: "healing" }) };
            if ((row.formula !== undefined) && (!modelRow || differs(row.formula, modelRow.formula))) {
                const expression = readFormula(row.formula, `healing.${index}.formula`, errors, { abilities: options.abilities ?? null });
                if (expression)
                    component.expression = expression;
            }
            if ((row.temporary !== undefined) && (!modelRow || (Boolean(row.temporary) !== modelRow.temporary))) {
                component.healingType = row.temporary ? "temporary" : "healing";
            }
            if ((row.onUser !== undefined) && (Boolean(row.onUser) !== (modelRow?.onUser ?? false))) {
                if (row.onUser)
                    component.appliesTo = "source";
                else
                    delete component.appliesTo;
            }
            return component;
        });
    },
    effects({ next, submitted, model, options, errors }) {
        const was = { ...next };
        const stored = new Map((next.effects ?? []).map((effect) => [effect.id, effect]));
        next.effects = rowsOf(submitted).map((row, index) => {
            const modelRow = model.find(entry => entry.id === row.id) ?? null;
            const changed = (field) => (row[field] !== undefined) && (!modelRow || differs(row[field], modelRow[field]));
            const effect = { ...(stored.get(row.id) ?? { id: row.id || `effect-${index + 1}`, type: "condition" }) };
            // A row of a kind the builder does not show (an item row) is kept exactly as written; it is edited on the Advanced tab.
            if (!["condition", "effect"].includes(effect.type) && !effect.conditionId)
                return effect;
            if (changed("kind")) {
                if (row.kind === "effect") {
                    delete effect.conditionId;
                    delete effect.levels;
                    Object.assign(effect, { type: "effect", name: effect.name || row.name || "Effect", ruleElements: effect.ruleElements ?? [],
                        duration: effect.duration ?? { value: 1, units: "rounds" } });
                }
                else {
                    for (const key of ["name", "slug", "img", "ruleElements", "duration", "endsWhen", "stack", "toggle", "replacesEarlier", "grantedActions"])
                        delete effect[key];
                    Object.assign(effect, { type: "condition", conditionId: row.conditionId || options.conditions?.[0] || "prone" });
                }
            }
            if ((effect.type === "condition") && changed("conditionId") && row.conditionId)
                effect.conditionId = row.conditionId;
            if (changed("levels") || changed("removes")) {
                const removes = row.removes !== undefined ? Boolean(row.removes) : (modelRow?.removes ?? false);
                const count = Math.max(1, Math.trunc(Math.abs(number(row.levels !== undefined ? row.levels : modelRow?.levels) ?? 1)));
                effect.levels = removes ? -count : count;
                // A condition it ends has no duration, and no field shows one.
                if (removes && changed("removes"))
                    delete effect.duration;
            }
            if (changed("concentration")) {
                if (row.concentration)
                    effect.concentration = true;
                else
                    delete effect.concentration;
            }
            if (changed("repeatSave")) {
                if (REPEAT_SAVE_TIMINGS.includes(row.repeatSave))
                    effect.repeatSave = row.repeatSave;
                else {
                    delete effect.repeatSave;
                    // A failed repeat's damage goes with the repeat (validation refuses it without one).
                    delete effect.repeatDamage;
                }
            }
            const setMetadata = (key, content) => {
                const { [key]: _old, ...metadata } = effect.metadata ?? {};
                if (content)
                    metadata[key] = content;
                if (Object.keys(metadata).length)
                    effect.metadata = metadata;
                else
                    delete effect.metadata;
            };
            const removesNow = (effect.type !== "condition") || ((effect.levels ?? 1) < 0);
            if (changed("escapeDC")) {
                const dc = number(row.escapeDC);
                setMetadata("escapeDC", (dc != null) && (dc > 0) && Math.trunc(dc));
            }
            if (changed("owedTo") || (removesNow && effect.metadata?.owedTo))
                setMetadata("owedTo", !removesNow && String(row.owedTo ?? "").trim());
            if (changed("slug") && (effect.type === "effect")) {
                const slug = groupSlug(row.slug);
                if (slug)
                    effect.slug = slug;
                else
                    delete effect.slug;
            }
            if (changed("tags"))
                setMetadata("tags", listOf(row.tags).length && listOf(row.tags));
            for (const [field, outcome] of [["onFailedSave", "failure"], ["onSuccessfulSave", "success"]])
                if (changed(field)) {
                    if (row[field])
                        effect.saveOutcomePolicy = outcome;
                    else if (field === "onFailedSave" ? isFailureOnly(effect.saveOutcomePolicy) : isSuccessOnly(effect.saveOutcomePolicy))
                        delete effect.saveOutcomePolicy;
                }
            for (const [field, key, content] of [["onUser", "appliesTo", "source"], ["repeatOnDamage", "repeatOnDamage", true], ["maxSize", "maxSize", row.maxSize],
                ["separate", "stack", "separate"], ["toggle", "toggle", true], ["replaces", "replacesEarlier", true]])
                if (changed(field)
                    && (!["separate", "toggle", "replaces"].includes(field) || (effect.type === "effect"))) {
                    if (row[field])
                        effect[key] = content;
                    else
                        delete effect[key];
                }
            if (changed("endsWhen") && !modelRow?.endsWhenReadOnly) {
                const endings = rowsOf(row.endsWhen).map(key => endingOf(String(key)));
                const endsWhen = endings.length > 1 ? endings : (endings[0] ?? null);
                // Only a custom effect has endings of its own; a condition's are in its metadata.
                const own = (effect.type === "effect") && (effect.metadata?.endsWhen == null);
                if (!own) {
                    delete effect.endsWhen;
                    setMetadata("endsWhen", endsWhen);
                }
                else if (endsWhen)
                    effect.endsWhen = endsWhen;
                else
                    delete effect.endsWhen;
            }
            // A condition may last a while too (a Trigger row shows its duration).
            if ((effect.type === "effect") || effect.conditionId) {
                if (changed("name"))
                    effect.name = String(row.name ?? "").trim() || "Effect";
                if (["durationValue", "durationUnits", "expiry"].some(changed)) {
                    const duration = { ...(effect.duration ?? {}) };
                    const assign = (key, field, read) => {
                        const value = read(row[field] !== undefined ? row[field] : modelRow?.[field]);
                        // A ValueExpression value has no field: left empty, it stays.
                        if ((value !== null) && (value !== ""))
                            duration[key] = value;
                        else if (!((key === "value") && (typeof duration.value === "object")))
                            delete duration[key];
                    };
                    assign("value", "durationValue", number);
                    assign("units", "durationUnits", value => String(value ?? ""));
                    assign("expiry", "expiry", value => String(value ?? ""));
                    // A number typed before its unit counts rounds; the unit set back to "until removed" takes the number with it.
                    if ((duration.value != null) && !duration.units) {
                        if (changed("durationValue"))
                            duration.units = "rounds";
                        else if (changed("durationUnits"))
                            delete duration.value;
                    }
                    if (Object.keys(duration).length)
                        effect.duration = duration;
                    else
                        delete effect.duration;
                }
                if ((row.rules !== undefined) && !changed("kind")) {
                    const rules = rowsToRules(row.rules, effect.ruleElements ?? [], { field: `effects.${index}.rules`, abilities: options.abilities ?? null,
                        label: effect.name ?? null });
                    errors.push(...rules.errors);
                    if (rules.changed)
                        effect.ruleElements = rules.ruleElements;
                }
            }
            return effect;
        });
        syncEffectChoice(next, was);
    },
    actsFrom({ next, submitted, model }) {
        const { value } = fields(submitted, model);
        const bond = value("bond"), status = String(value("status") ?? "").trim(), within = number(value("within"));
        if (!bond)
            return void delete next.actsFrom;
        // What has no field here (`eligible`) stays.
        const { status: _status, within: _within, sight: _sight, orSelf: _orSelf, ...kept } = next.actsFrom ?? {};
        next.actsFrom = { ...kept, bond, ...((bond === "marked") ? { status } : {}), ...(within ? { within } : {}),
            ...(value("ownSight") ? { sight: "own" } : {}), ...(value("orSelf") ? { orSelf: true } : {}) };
    },
    picks({ next, submitted, model }) {
        const entries = picksOf(next, claimedChoices(next));
        const rows = rowsOf(submitted);
        next.configuration = (next.configuration ?? []).map((entry) => {
            const shown = entries.includes(entry) ? model.find(row => row.id === entry.id) : null;
            const row = shown && rows.find(each => each.id === entry.id);
            return row ? writePick(entry, row, shown, differs) : entry;
        });
    },
    uses({ next, submitted }) {
        const written = writeUses(next, submitted, differs);
        for (const key of ["uses", "configuration"]) {
            if (written[key])
                next[key] = written[key];
            else
                delete next[key];
        }
    },
    choices({ next, submitted, model, view }) {
        if (view.effectChoiceReadOnly)
            return;
        const { value } = fields(submitted, model);
        const mode = value("effectMode");
        if (view.effectModes.includes(mode))
            syncEffectChoice(next, next, mode);
    }
};
/**
 * The level the level-up dialog lists a spell at (`metadata.spellLevel`): a cantrip's 0, else its slot's (`level`), written
 * when either changed (`force`) or it has none yet. With no slot (a monster's spell) it keeps the level it had.
 */
function writeSpellLevel(next, level, force) {
    const { spellLevel: stored, ...metadata } = next.metadata ?? {};
    const tags = next.tags ?? [];
    if (!tags.includes("spell") || ((stored != null) && !force))
        return;
    const own = tags.includes("cantrip") ? 0 : (level || stored || null);
    if ((own !== null) || (stored != null))
        next.metadata = { ...metadata, ...(own === null ? {} : { spellLevel: own }) };
}
/** Set or remove one part of who among the targets is chosen, dropping the policy once nothing is left. */
function setRefinement(targeting, key, content) {
    const { [key]: _old, ...policy } = targeting.refinementPolicy ?? {};
    if (content)
        policy[key] = content;
    if (Object.keys(policy).length)
        targeting.refinementPolicy = policy;
    else
        delete targeting.refinementPolicy;
}
/** The Action a lasting area runs when it does nothing yet: a spell's still counts as one of its school. */
const lastingAction = (definition) => ({ schemaVersion: 1, id: `${definition.id || "action"}:lasting`, label: definition.label ?? "", costs: { allOf: [] },
    tags: (definition.tags ?? []).filter((tag) => ["spell", "magical"].includes(tag) || isSchool(tag)) });
/** A trigger's Action with its first damage row, first condition and save written from the row. */
function triggerAction({ next, view, value, changed, onSuccess, options, action: stored, fail }) {
    const errors = [];
    let action = stored ? clone(stored) : lastingAction(next);
    if (changed("formula") || changed("damageType")) {
        const [first, ...rest] = action.damage ?? [];
        const text = String(value("formula") ?? "").trim();
        const expression = (view.formulaReadOnly || !changed("formula")) ? first?.expression
            : (text ? readFormula(text, "formula", errors, { abilities: options.abilities ?? null }) : null);
        action.damage = expression ? [{ ...(first ?? { id: nextRowId(rest, "damage"), provenance: (action.tags ?? []).includes("spell") ? "spell-base" : "additional" }),
                expression, damageType: String(value("damageType") || "untyped").trim().toLowerCase() }, ...rest] : rest;
    }
    const save = String(value("save") ?? "");
    if ((changed("condition") || changed("save")) && !view.conditionReadOnly) {
        const [first, ...rest] = action.effects ?? [];
        const { saveOutcomePolicy: _policy, ...plain } = first ?? { id: nextRowId(rest, "effect"), type: "condition" };
        const kept = (first && !changed("save")) ? first : { ...plain, ...(save ? { saveOutcomePolicy: "failure" } : {}) };
        action.effects = value("condition") ? [{ ...kept, conditionId: String(value("condition")) }, ...rest] : rest;
    }
    if (!view.saveReadOnly && (save || changed("save"))) {
        const result = builderToDefinition({ roll: { kind: save ? "save" : "none", saveAbility: save, onSuccess,
                ...(view.dcReadOnly ? {} : { dc: value("dc") }) } }, action, options);
        errors.push(...result.errors);
        action = result.definition;
    }
    for (const error of errors)
        fail(error.field === "roll.dc" ? "dc" : error.field, error);
    return action;
}
/** The definition with one more row in `section`, filled with a valid default. */
export function addBuilderRow(definition, section, { conditions = null, alternative = false, index = null } = {}) {
    const next = clone(definition);
    if (section === "picks") {
        // A new choice, or one more option of the choice in row `index`.
        const configuration = next.configuration ?? [];
        const entry = (index === null) ? null : picksOf(next, claimedChoices(next))[index];
        next.configuration = entry ? configuration.map(each => (each === entry ? withOption(entry) : each)) : [...configuration, ...((index === null) ? [newPick(configuration)] : [])];
        return next;
    }
    if (section === "uses")
        return addUse(next);
    const spell = (next.tags ?? []).includes("spell");
    if (section === "costs") {
        // A row of the last way to pay, or (`alternative`) a new way to pay.
        const groups = costGroups(next.costs);
        if (alternative && groups.at(-1)?.length)
            groups.push([]);
        groups.at(-1).push({ capability: "action", amount: 1 });
        next.costs = withCostGroups(next.costs, groups);
        return next;
    }
    if (section === "targetPools") {
        next.targetPools = [...(next.targetPools ?? []), { resourceId: "uses", amount: 1 }];
        return next;
    }
    if (section === "restores") {
        next.restores = [...(next.restores ?? []), { resourceId: "uses", amount: 1 }];
        return next;
    }
    if (section === "triggers") {
        // Only a lasting area does anything later.
        if (next.area?.persistence)
            next.area.persistence.triggers = [...(next.area.persistence.triggers ?? []), { on: ["area.entered"], once: "turn",
                    action: { ...lastingAction(next), damage: [{ id: "damage-1", expression: { type: "dice", number: 1, faces: 6 }, damageType: next.damage?.[0]?.damageType ?? "fire",
                                provenance: spell ? "spell-base" : "additional" }] } }];
        return next;
    }
    const rows = next[section] ?? [];
    const id = nextRowId(rows, section === "effects" ? "effect" : section);
    if (section === "damage") {
        const first = rows[0];
        rows.push({ id, expression: { type: "dice", number: 1, faces: 6 }, damageType: first?.damageType ?? (spell ? "fire" : "slashing"),
            provenance: first ? "additional" : (spell ? "spell-base" : "weapon-base"),
            ...(first?.saveOutcomePolicy ? { saveOutcomePolicy: clone(first.saveOutcomePolicy) }
                : (!first && next.save) ? { saveOutcomePolicy: { success: "half", failure: "full" } } : {}) });
    }
    else if (section === "healing")
        rows.push({ id, expression: { type: "dice", number: 1, faces: 8 }, healingType: "healing" });
    else
        rows.push({ id, type: "condition", conditionId: conditions?.[0] ?? "prone", ...(next.save ? { saveOutcomePolicy: "failure" } : {}) });
    next[section] = rows;
    if (section === "effects")
        syncEffectChoice(next, definition);
    return next;
}
/** The builder's `values` with an unsaved draft's `submitted` ones over them: what a sheet with a mistake in it shows. */
export function withBuilderDraft(values, submitted = {}) {
    // A save the draft adds counts, as it does once saved: half damage on a success until the form says otherwise.
    const over = (stored, row, save) => ({ ...stored, ...((save && (row.onSuccess === undefined)) ? { onSuccess: "half" } : {}), ...row });
    const next = { ...values };
    for (const [section, posted] of Object.entries(submitted)) {
        if (Array.isArray(next[section]))
            next[section] = next[section].map((row, index) => (posted?.[index]
                ? over(row, (section === "picks") ? { ...posted[index], options: withBuilderDraft({ options: row.options }, { options: posted[index].options }).options } : posted[index], (section === "triggers") && !row.save && Boolean(posted[index].save)) : row));
        else if (next[section])
            next[section] = over(next[section], posted ?? {}, (section === "roll") && (next.roll.kind !== "save") && (posted?.kind === "save"));
    }
    return next;
}
/** The definition without row `index` of `section`, or without option `option` of that choice (or Action `option` of those that effect gives). */
export function removeBuilderRow(definition, section, index, option = null) {
    const next = clone(definition);
    if (section === "picks") {
        const entry = picksOf(next, claimedChoices(next))[index];
        next.configuration = (next.configuration ?? []).flatMap((each) => ((each !== entry) ? [each] : (option === null) ? [] : [withoutOption(each, option)].filter(Boolean)));
        return next;
    }
    if (section === "uses")
        return removeUse(next, index);
    if ((section === "effects") && (option !== null))
        return takeAction(next, index, option);
    const removedId = definition[section]?.[index]?.id;
    if (section === "costs") {
        // `index` counts rows across every way to pay, as the form lists them.
        const groups = costGroups(next.costs);
        let at = index;
        for (const group of groups) {
            if (at < group.length) {
                group.splice(at, 1);
                break;
            }
            at -= group.length;
        }
        next.costs = withCostGroups(next.costs, groups);
    }
    else if (section === "triggers")
        next.area?.persistence?.triggers?.splice(index, 1);
    else if (Array.isArray(next[section]))
        next[section].splice(index, 1);
    if (section === "effects")
        syncEffectChoice(next, definition);
    // What a higher slot or more charges add goes to the first row left, unless that row has its own (Flame Strike).
    const scale = ["upcast", "healing"].find(key => ROWS_OF_SCALE[key] === section);
    if (scale && Array.isArray(next.configuration)) {
        const scaled = new Set(next.configuration.flatMap((entry) => (entry?.effects ?? [])
            .flatMap((effect) => isScale(effect, scale) ? effect.componentIds ?? [] : [])));
        const first = next[section][0]?.id;
        for (const entry of next.configuration)
            if (scaleOf(entry, scale))
                entry.effects = entry.effects.flatMap((effect) => {
                    if (!isScale(effect, scale) || !effect.componentIds?.includes(removedId))
                        return [effect];
                    const left = effect.componentIds.filter((id) => id !== removedId);
                    const componentIds = left.length ? left : (first && !scaled.has(first)) ? [first] : [];
                    return componentIds.length ? [{ ...effect, componentIds }] : [];
                });
    }
    if (removedId && ["damage", "healing", "effects"].includes(section) && Array.isArray(next.configuration))
        next.configuration = forgetPart(next.configuration, removedId);
    // A removed damage row takes its chosen type with it.
    if ((section === "damage") && Array.isArray(next.configuration)) {
        const ids = new Set((next.damage ?? []).map((component) => component.id));
        next.configuration = next.configuration.filter((entry) => !((entry?.type === "damage-type")
            && (entry.effects?.[0]?.componentIds ?? []).some((componentId) => !ids.has(componentId))));
    }
    return next;
}
const SECTION_OF_PATH = { costs: "costs", longUse: "costs", replacesAttack: "costs", attunement: "costs", restores: "restores", targetPools: "targetPools", range: "range", targeting: "targets", actsFrom: "targets", area: "area", attack: "roll",
    save: "roll", check: "roll", damage: "damage", healing: "healing", rest: "healing", effects: "effects", concentration: "basics", requires: "requires", ends: "ends", grantItems: "grants", transform: "transform", summon: "summon", controllerCosts: "costs", spellDcBonus: "roll", stabilize: "healing", counters: "ends", configuration: "picks", uses: "uses", teleport: "teleport", push: "push", rider: "reroll" };
/** What the engine refuses, in the Builder's own words. */
const PLAIN_ISSUES = [[/^effects\.\d+\.toggle$/, { key: "Toggle" }], [/^transform$/, { key: "NoForm" }],
    [/^transform\.formFrom$/, { key: "NeedsOneTarget" }]];
/** What every creature can pay with; anything else is a pool it must have. */
const EVERY_CREATURE_PAYS = ["action", "bonus-action", "reaction", "movement", "temporary-hit-points"];
/**
 * What is wrong with a definition, by builder section: the engine validator's errors, and warnings for things that
 * are valid but probably not meant (it deals damage but has no targets). `pools`: the ids of the pools the creature that
 * has it can hold, for an Action on one; a cost or a refill naming another can never be paid. `offered`: whether a rule
 * offers it as a reaction.
 */
export function builderIssues(definition, { pools = null, offered = true } = {}) {
    const validation = validateActionDefinition(definition);
    const issues = (validation.errors ?? []).map(error => ({ level: "error", section: SECTION_OF_PATH[error.path.split(".")[0] ?? ""]
            ?? "advanced", path: error.path, ...(PLAIN_ISSUES.find(([path]) => path.test(error.path))?.[1] ?? { text: error.reason }) }));
    const outcomes = (definition.damage?.length ?? 0) + (definition.healing?.length ?? 0) + (definition.effects?.length ?? 0) + (definition.targetPools?.length ?? 0);
    if (outcomes && !definition.targeting)
        issues.push({ level: "warning", section: "targets", key: "NoTargets" });
    if ((definition.attack || definition.save) && !definition.damage?.length && !definition.effects?.length && !definition.targetPools?.length && !definition.uses?.length) {
        issues.push({ level: "warning", section: "roll", key: "NothingHappens" });
    }
    // Neither a cantrip nor cast from a slot: the level-up dialog can't tell which level to offer it at.
    if (definition.metadata?.spellLists?.length && (definition.metadata.spellLevel == null))
        issues.push({ level: "warning", section: "basics", key: "NoSpellLevel" });
    if (["single", "multiple"].includes(definition.targeting?.type) && !definition.range)
        issues.push({ level: "warning", section: "range", key: "NoRange" });
    // A contest is against one creature.
    if (definition.check?.contest && !((definition.targeting?.type === "single") && ((definition.targeting.count ?? 1) === 1))) {
        issues.push({ level: "warning", section: "roll", key: "ContestNeedsTarget" });
    }
    if (creaturesOf(definition, definition.summon, "actorRef")?.some(uuid => !/(^|\.)Actor\./.test(uuid)))
        issues.push({ level: "warning", section: "summon", key: "NoCreature" });
    if (picksOf(definition, claimedChoices(definition)).some(entry => !entry.label || entry.options.some((option) => !option.label))) {
        issues.push({ level: "warning", section: "picks", key: "NoLabel" });
    }
    const ways = costGroups(definition.costs);
    if (!offered && ways.length && ways.every(way => way.some(cost => cost?.capability === "reaction"))) {
        issues.push({ level: "warning", section: "costs", key: "ReactionNotOffered" });
    }
    if (pools) {
        const named = [["costs", costGroups(definition.costs).flat().map(cost => cost?.capability)],
            ["charges", [chargeChoice(definition.configuration)?.pool]], ["restores", (definition.restores ?? []).map((entry) => entry.resourceId ?? entry.resource)]];
        for (const [section, ids] of named)
            for (const pool of new Set(ids)) {
                if (pool && !EVERY_CREATURE_PAYS.includes(String(pool)) && !String(pool).startsWith("spell-slot.") && (pool !== "hit-die") && !pools.includes(String(pool))) {
                    issues.push({ level: "warning", section, key: "UnknownPool", data: { pool: String(pool) } });
                }
            }
    }
    return issues;
}
export { ROW_SECTIONS };
/** The area shapes the Builder offers. */
export const AREA_SHAPES = Object.freeze(["radial", "emanation", "cone", "line", "cube", "wall"]);
/** Nothing stored (null, false, "", an empty list or object: the data model's defaults) is nothing to rebuild. */
const isNothing = (entry) => (entry == null) || (entry === false) || (entry === "") || ((typeof entry === "object") && !Object.keys(entry).length);
const gapIf = (gap) => (gap ? [""] : []);
const distance = { value: true, unit: true };
const isExpression = (value) => Boolean(value) && (typeof value === "object");
const formulaSpec = (value) => gapIf(formatFormula(value) === null);
const summonSpec = (value) => gapIf(summonFormula(value) === null);
const onOff = (value) => gapIf(typeof value !== "boolean");
const dcSpec = (dc) => gapIf(dcText(dc) === null);
const endingGap = (endsWhen) => gapIf(endingKeys(endsWhen) === null);
/** What a trigger's row does not show of the Action it runs: anything but one damage row, one condition and a save. */
function triggerGaps(action, options) {
    const shown = ["schemaVersion", "id", "label", "tags", "costs", "save", "damage", "effects"];
    const rowGaps = [...((action.damage?.length ?? 0) > 1 ? ["damage"] : []), ...((action.effects ?? []).some((effect, index) => index
            || Object.keys(effect).some(key => !["id", "type", "conditionId", "saveOutcomePolicy"].includes(key))
            || (isFailureOnly(effect.saveOutcomePolicy) !== Boolean(action.save))) ? ["effects"] : [])];
    const others = Object.keys(action).filter(key => !shown.includes(key) && !isNothing(action[key]));
    return [...new Set([...others, ...rowGaps, ...builderGaps({ ...action, effects: [] }, options).filter(gap => !others.includes(gap.split(".")[0]))])]
        .map(gap => `.${gap}`);
}
const GAP_SPEC = {
    schemaVersion: true, id: true, label: true, slug: true, description: true, img: true, metadata: true, policies: true,
    category: (category) => gapIf(category !== "action"),
    // One school has a field.
    tags: (tags) => ((Array.isArray(tags) ? tags : []).filter(isSchool).length > 1 ? [".school"] : []),
    concentration: { duration: { value: (value) => gapIf(typeof value !== "number"), units: true } },
    requires: (predicate) => gapIf(requirement(predicate) === null),
    ends: { spells: true, tags: true, statuses: true, concentration: true, summons: true, areas: true, fromSource: true, summonedBy: true, ownAreas: true, on: true, instead: true },
    // Shown with an attack, below.
    ammunition: true,
    costs: { allOf: [{ capability: true, amount: true, unit: true }], anyOf: [[{ capability: true, amount: true, unit: true }]] },
    longUse: { value: true, units: true },
    replacesAttack: true,
    rest: true,
    attunement: true,
    stabilize: true, counters: true, spellDcBonus: true, controllerCosts: (costs) => gapIf(controllerCostOf(costs) === null),
    restores: [{ resourceId: true, resource: true, amount: true, amountExpression: formulaSpec, refuseWhenFull: true }],
    targetPools: [{ resourceId: true, amount: true, amountExpression: formulaSpec, takes: true, maxLevel: true, on: true }],
    range: { type: true, distance, normal: distance, long: distance },
    targeting: { type: true, required: true, count: (count) => gapIf(typeof count !== "number"), refinementPolicy: { minSelections: true, requiresSelection: true },
        notHostile: true, notSelf: true, selfIfNone: true, repeatable: true, maxSize: true, sourceCondition: true,
        eligible: (predicate) => gapIf(eligibility(predicate) === null) },
    push: { distance: true, toward: true, maxSize: true, from: (from) => gapIf(from !== "area"), half: true, success: true, failedBy: { by: true, distance: true }, up: true, self: true, on: (on) => gapIf(!["failure", "success"].includes(String(on))) },
    actsFrom: { bond: true, status: true, within: true, sight: true, orSelf: true },
    grantItems: { items: true, quantity: (quantity) => gapIf(isExpression(quantity) && (formatFormula(quantity) === null)),
        lasts: { until: true, value: true, units: true }, replaces: true },
    teleport: { distance: true, withTargets: true, to: { marks: true, random: true }, who: true },
    rider: (rider) => gapIf(Object.keys(rider).some(key => key !== "rerollDamage")),
    // `spellLevel` is the cast level its bonuses read when no slot is chosen.
    summon: { actorRef: true, choiceId: true, count: (count) => gapIf(!Number.isInteger(count)), counts: true, rounds: summonSpec, concentration: true, spellLevel: true,
        initiative: true, uncontrolled: true, leavesAtDeath: true, limit: (limit) => gapIf(typeof limit !== "number"), fades: true,
        controllerCosts: (costs) => gapIf(!same(costs, COMMANDED)), match: { attacks: onOff, saves: onOff }, endsWhen: (endsWhen) => gapIf(summonEndings(endsWhen) === null),
        bonuses: Object.fromEntries(SUMMON_BONUSES.map(key => [key, summonSpec])),
        rules: (rules, { abilities }) => ruleGaps(rules, { abilities: abilities ?? null }).map(gap => `.${gap}`) },
    // Its list of forms is checked whole, below.
    transform: { formRef: true, choiceId: true, formFrom: true, revert: true, targets: true, takes: true, keepItemTypes: true, copies: true, keepsSpellcasting: true,
        temporaryHealth: true, untilTemporaryHealthLost: true, hitPoints: true, duration: { value: (value) => gapIf(typeof value !== "number"), units: true },
        concentration: true, limits: { challenge: true }, status: true },
    area: { shape: (shape) => gapIf(!AREA_SHAPES.includes(shape)), size: distance, width: distance, height: distance,
        persistence: { oncePerTurn: true, duration: { value: true, unit: true }, concentration: true,
            obscures: true, affects: true, surface: true, difficultTerrain: { cost: true }, blocks: true, hidden: true, replacesEarlier: true, endsBeyond: true, endsWhen: true, endsWhenReached: (entries) => gapIf(reachedTags(entries) === null),
            triggers: [{ on: true, once: true, per: true, passes: true, action: triggerGaps }] } },
    attack: { type: true, statistic: true, fixedBonus: true, defenseKey: true, proficient: true, ability: (ability) => gapIf(Array.isArray(ability) && (ability.length !== 2)), weapon: { category: true, base: true, mastery: true, melee: true },
        properties: (properties) => gapIf(properties.some(property => !Object.values(ATTACK_PROPERTIES).includes(property))) },
    save: { ability: true, check: (picks) => gapIf(picks.length !== 1), dc: dcSpec },
    check: { ability: true, skill: true, tool: true, contest: { skills: true, tie: true }, dc: dcSpec },
    damage: [{ id: true, expression: formulaSpec, damageType: true, provenance: true, saveOutcomePolicy: true }],
    healing: [{ id: true, expression: formulaSpec, healingType: true, appliesTo: (who) => gapIf(who !== "source") }],
    effects: [{ id: true, type: (type) => gapIf(!["condition", "effect"].includes(type)), conditionId: true, levels: true, concentration: true,
            saveOutcomePolicy: (policy) => gapIf(!isFailureOnly(policy) && !isSuccessOnly(policy)), name: true, slug: true, img: true,
            duration: { value: true, units: true, expiry: true }, metadata: { escapeDC: (dc) => gapIf(["save", "none"].includes(dc)), tags: true, owedTo: true, endsWhen: endingGap }, repeatSave: true,
            // What each given Action's own sheet could not show is not shown here either.
            grantedActions: (given, options) => given.flatMap(entry => builderGaps(entry?.system?.definition, options)).map(gap => `.${gap}`),
            appliesTo: true, maxSize: true, repeatOnDamage: true, stack: true, toggle: true, replacesEarlier: true, endsWhen: endingGap,
            ruleElements: (rules, { abilities }) => ruleGaps(rules, { abilities: abilities ?? null }).map(gap => `.${gap}`) }],
    // The spell slot choice, and a draw, are checked whole, below.
    configuration: true, draw: true,
    uses: [{ action: true, target: true, when: true, anyRange: true }]
};
function specGaps(value, spec, path, gaps, options) {
    if ((value == null) || (spec === true))
        return;
    if (typeof spec === "function") {
        for (const gap of spec(value, options))
            gaps.add(`${path}${gap}`);
        return;
    }
    if (Array.isArray(spec)) {
        for (const entry of (Array.isArray(value) ? value : []))
            specGaps(entry, spec[0], path, gaps, options);
        return;
    }
    if (typeof value !== "object") {
        gaps.add(path);
        return;
    }
    for (const [key, entry] of Object.entries(value)) {
        const child = path ? `${path}.${key}` : key;
        if (isNothing(entry))
            continue;
        if (!(key in spec))
            gaps.add(child);
        else
            specGaps(entry, spec[key], child, gaps, options);
    }
}
/**
 * What of a stored definition the Builder (and its rule rows) cannot show or edit, as dotted part names
 * ("costs.anyOf", "attack.weapon", "effects.ruleElements.ArmorClass"). Empty when a homebrewer could rebuild the
 * whole Action in the Builder; the homebrew census (scripts/content/homebrew-census.mjs) counts these.
 */
export function builderGaps(definition, options = {}) {
    const d = definition ?? {};
    const gaps = new Set();
    specGaps(d, GAP_SPEC, "", gaps, options);
    const damage = Array.isArray(d.damage) ? d.damage : [];
    if (d.save && (saveSuccessDamage(damage) === "mixed"))
        gaps.add("damage.saveOutcomePolicy");
    const view = definitionToBuilder(d, options);
    const slot = spellSlotChoice(d.configuration);
    // The Builder edits a spell slot, a choice of charges, a damage row's chosen type and "apply one of these effects"; any other choice is Advanced.
    const effectChoice = effectChoiceOf(d);
    if (d.draw && !((effectChoice?.mode === "dice") && effectChoice.simple))
        gaps.add("draw");
    const charges = chargeChoice(d.configuration);
    if (view.formsReadOnly)
        gaps.add("transform.choiceId");
    if (view.summonedReadOnly)
        gaps.add("summon.choiceId");
    else if (view.summonCountReadOnly)
        gaps.add("summon.counts");
    // A creature whose choosing changes something else too has a list, and no field for that.
    const lists = [view.formsReadOnly ? null : d.transform, view.summonedReadOnly ? null : d.summon].map(part => creatureChoice(d, part)).filter((entry) => Boolean(entry) && !entry.options?.some((option) => option?.effects));
    const picks = picksOf(d, claimedChoices(d));
    const editable = (entry) => picks.includes(entry) || lists.includes(entry) || (weaponChoices(d).includes(entry) && plainWeaponChoice(entry)) || (entry === slot?.entry) || (entry === charges?.entry) || ((entry === effectChoice?.entry) && effectChoice.simple)
        || damage.some(component => damageTypeChoiceOf(d.configuration, component.id) === entry);
    if ((d.configuration ?? []).some((entry) => !editable(entry)))
        gaps.add("configuration");
    for (const [entry, base] of [[slot?.entry, view.slot.level], [charges?.entry, charges?.min]]) {
        if (!entry)
            continue;
        for (const effect of (entry.effects ?? [])) {
            if ((effect?.type === "bindChoice") && (entry === charges?.entry) && view.reroll.spent)
                continue;
            if (!SCALE_KEYS.some(key => scaleOf(entry, key) === effect))
                gaps.add(`configuration.${effect?.type}`);
        }
        for (const gap of scaleGaps(entry, base, d))
            gaps.add(gap);
    }
    if (view.reroll.countReadOnly)
        gaps.add("rider");
    if (d.ammunition && !d.attack)
        gaps.add("ammunition");
    return [...gaps].sort();
}
const ACTION = { allOf: [{ capability: "action", amount: 1 }] };
const SPELL_DC = { valueExpression: { type: "add", terms: [{ type: "constant", value: 8 }, { type: "proficiency-bonus" }, { type: "spellcasting-modifier" }] } };
const dice = (count, faces) => ({ type: "dice", number: count, faces });
/** Starting points for a new Action; applying one replaces everything but the Action's identity. */
export const ACTION_TEMPLATES = {
    melee: { costs: ACTION, targeting: { type: "single", required: true, count: 1 }, range: { type: "reach", distance: { value: 5, unit: "ft" } },
        attack: { type: "melee", statistic: "weapon", defenseKey: "ac", proficient: true },
        damage: [{ id: "damage-1", expression: dice(1, 8), damageType: "slashing", provenance: "weapon-base" }] },
    ranged: { costs: ACTION, targeting: { type: "single", required: true, count: 1 },
        range: { type: "ranged", normal: { value: 80, unit: "ft" }, long: { value: 320, unit: "ft" } },
        attack: { type: "ranged", statistic: "weapon", defenseKey: "ac", proficient: true },
        damage: [{ id: "damage-1", expression: dice(1, 6), damageType: "piercing", provenance: "weapon-base" }] },
    spellAttack: { tags: ["spell"], costs: ACTION, targeting: { type: "single", required: true, count: 1 },
        range: { type: "ranged", normal: { value: 120, unit: "ft" } }, attack: { type: "ranged", statistic: "spell", defenseKey: "ac", proficient: true },
        damage: [{ id: "damage-1", expression: dice(1, 10), damageType: "fire", provenance: "spell-base" }] },
    save: { tags: ["spell"], costs: ACTION, targeting: { type: "single", required: true, count: 1 },
        range: { type: "ranged", normal: { value: 60, unit: "ft" } }, save: { ability: "fortitude", dc: SPELL_DC },
        damage: [{ id: "damage-1", expression: dice(2, 6), damageType: "poison", provenance: "spell-base",
                saveOutcomePolicy: { success: "half", failure: "full" } }] },
    areaSave: { tags: ["spell"], costs: ACTION, targeting: { type: "area" }, range: { type: "ranged", normal: { value: 150, unit: "ft" } },
        area: { shape: "radial", size: { value: 20, unit: "ft" } }, save: { ability: "agility", dc: SPELL_DC },
        damage: [{ id: "damage-1", expression: dice(8, 6), damageType: "fire", provenance: "spell-base",
                saveOutcomePolicy: { success: "half", failure: "full" } }] },
    healing: { tags: ["spell"], costs: ACTION, targeting: { type: "single", required: true, count: 1 },
        range: { type: "touch", distance: { value: 5, unit: "ft" } },
        healing: [{ id: "healing-1", expression: { type: "add", terms: [dice(2, 8), { type: "spellcasting-modifier" }] }, healingType: "healing" }] },
    buff: { tags: ["spell"], costs: ACTION, targeting: { type: "multiple", required: true, count: 3 }, range: { type: "ranged", normal: { value: 30, unit: "ft" } },
        effects: [{ id: "effect-1", type: "effect", name: "Inspired", duration: { value: 10, units: "rounds" },
                ruleElements: [{ schemaVersion: 1, id: "rule-1", type: "Modifier", data: { domains: ["attack"], value: 1, modifierType: "status" } },
                    { schemaVersion: 1, id: "rule-2", type: "Modifier", data: { domains: ["save"], value: 1, modifierType: "status" } }] }] },
    debuff: { tags: ["spell"], costs: ACTION, targeting: { type: "single", required: true, count: 1 }, range: { type: "ranged", normal: { value: 60, unit: "ft" } },
        save: { ability: "wits", dc: SPELL_DC },
        effects: [{ id: "effect-1", type: "effect", name: "Hexed", saveOutcomePolicy: "failure", duration: { value: 10, units: "rounds" },
                ruleElements: [{ schemaVersion: 1, id: "rule-1", type: "RollMode", data: { domains: ["attack"], mode: "disadvantage" } }] }] },
    aura: { tags: ["spell"], costs: ACTION, targeting: { type: "self" }, range: { type: "self" },
        effects: [{ id: "effect-1", type: "effect", name: "Warding Aura", duration: { value: 10, units: "rounds" },
                ruleElements: [{ schemaVersion: 1, id: "rule-1", type: "Aura", data: { radius: 10, affects: "allies",
                            ruleElements: [{ schemaVersion: 1, id: "rule-1-1", type: "Modifier", data: { domains: ["defense.ac"], value: 1, modifierType: "untyped" } }] } }] }] },
    reaction: { tags: ["spell"], costs: { allOf: [{ capability: "reaction", amount: 1 }] }, targeting: { type: "self" }, range: { type: "self" },
        effects: [{ id: "effect-1", type: "effect", name: "Shield", duration: { value: 1, units: "rounds", expiry: "turnStart" },
                ruleElements: [{ schemaVersion: 1, id: "rule-1", type: "Modifier", data: { domains: ["defense.ac"], value: 5, modifierType: "untyped" } }] }] },
    legendary: { costs: { allOf: [{ capability: "legendary-action", amount: 1 }] }, targeting: { type: "single", required: true, count: 1 },
        range: { type: "reach", distance: { value: 10, unit: "ft" } }, attack: { type: "melee", statistic: "weapon", defenseKey: "ac", proficient: true },
        damage: [{ id: "damage-1", expression: dice(2, 8), damageType: "bludgeoning", provenance: "weapon-base" }] },
    custom: { costs: ACTION }
};
/** A fresh definition from template `key`, keeping the stored definition's id and label. */
export function applyActionTemplate(stored, key, { fallbackId = null } = {}) {
    const template = ACTION_TEMPLATES[key];
    if (!template)
        return null;
    return { schemaVersion: 1, id: stored?.id || fallbackId || "", label: stored?.label ?? "", ...clone(template) };
}
