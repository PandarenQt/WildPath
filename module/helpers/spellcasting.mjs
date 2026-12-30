/**
 * Class and spellcasting progression for the 2024 rules, as pure data functions. The Actor model derives
 * its total level, original class and spell slots from these; another ruleset replaces this module rather
 * than branching inside callers (AGENTS §10).
 */
import { namedValues } from "./modifiers.mjs";
// A third caster (Eldritch Knight, Arcane Trickster) casts through its subclass: `effectiveSpellcasting`.
// HALF_DOWN is the 2014 half caster: no slots at level 1, and rounded down beside another casting class.
export const SPELLCASTING_PROGRESSIONS = Object.freeze({ NONE: "none", FULL: "full", HALF: "half", HALF_DOWN: "half-down", THIRD: "third", PACT: "pact" });
/**
 * When a class lets one of its cantrips or prepared spells be replaced (2024): at each of its later levels (`level`), after
 * a Long Rest (`longRest`), or any number of them after a Long Rest (`longRestAll`).
 */
export const SPELL_SWAPS = Object.freeze({ cantrips: Object.freeze(["level", "longRest"]), spells: Object.freeze(["level", "longRest", "longRestAll"]) });
/** The pool that holds slots of one spell level; slot payments name it as their capability. */
export const spellSlotPoolId = (spellLevel) => `spell-slot.${spellLevel}`;
/** The pool of Pact Magic slots: it pays for any slot up to its level (action-economy), recovered on a Short Rest. */
export const PACT_SLOT_POOL = "spell-slot.pact";
/** The pool that holds a creature's Hit Dice of one size (`hit-die.d10`). */
export const hitDiePoolId = (faces) => `hit-die.d${faces}`;
/**
 * Spending `count` Hit Dice of `faces`: each heals its roll plus the Fortitude modifier, at least `minimum` (2024: 1;
 * 2014: 0). Each die counts as at least what reaches that minimum (its `min`, as Great Weapon Fighting's), so the dice's
 * total alone, typed physical dice too, gives the healing: the total plus the modifier per die.
 * A creature's Hit Die outcomes (`hitDieOutcomes`) change it: `maximum` gives `fixed`, the dice's total unrolled (each
 * die its largest face), `twice` rolls each die twice and keeps the higher, `minimumDie` is a face a lower one counts as,
 * and `factor` multiplies the healing once floored.
 */
export function hitDiceSpend(count, faces, modifier, { minimum = 1, maximum = false, factor = 1, twice = false, minimumDie = 0 } = {}) {
    // A floor above the die (a modifier of -faces or less) leaves every die at its minimum: the healing's own floor.
    const floor = Math.min(Math.max(minimum - modifier, minimumDie), faces);
    const least = floor > 1 ? `min${floor}` : "";
    return { formula: twice ? Array(count).fill(`2d${faces}${least}kh`).join(" + ") : `${count}d${faces}${least}`, fixed: maximum ? count * faces : null,
        // shortcut: a doubled heal doubles the modifier part too (Q154 (b) default); split it if the owner rules otherwise.
        healing: (total) => factor * Math.max(count * minimum, total + (count * modifier)) };
}
/**
 * What a creature's `RollOutcome`s on `healing.hitDie` do to the Hit Point Dice it spends: `maximum` (Potion of
 * Vitality: each die heals its largest face, unrolled) and `factor` (2 under any `double`, Periapt of Wound Closure;
 * two doubles still give 2), and only where a rule gives them, `twice` (`roll-twice`: each die rolled twice, the higher
 * kept) and `minimumDie` (the highest `minimum-die` threshold: a die that shows less counts as it).
 */
export function hitDieOutcomes(outcomes = []) {
    const minimumDie = Math.max(0, ...outcomes.filter(entry => entry?.outcome === "minimum-die").map(entry => Number(entry.threshold) || 0));
    return { maximum: outcomes.some(entry => entry?.outcome === "maximum"),
        factor: outcomes.some(entry => entry?.outcome === "double") ? 2 : 1,
        ...(outcomes.some(entry => entry?.outcome === "roll-twice") ? { twice: true } : {}), ...(minimumDie > 1 ? { minimumDie } : {}) };
}
/**
 * The healing expression an Action pays with Hit Point Dice, each of its dice as its creature's `twice` and `minimumDie`
 * have it: a die of its own that keeps the higher of two (`keepHighest`), and a face none counts below (`faceMinimum`).
 */
export function withHitDieOutcomes(expression, { twice = false, minimumDie = 0 } = {}) {
    if (!expression || (typeof expression !== "object") || (!twice && !minimumDie))
        return expression;
    if (Array.isArray(expression))
        return expression.map(part => withHitDieOutcomes(part, { twice, minimumDie }));
    if (expression.type !== "dice")
        return Object.fromEntries(Object.entries(expression).map(([key, part]) => [key, withHitDieOutcomes(part, { twice, minimumDie })]));
    const { bonus, ...dice } = expression;
    const floored = minimumDie > 1 ? { ...dice, faceMinimum: Math.min(minimumDie, Number(dice.faces ?? dice.sides) || minimumDie) } : dice;
    if (!twice)
        return (bonus == null) ? floored : { ...floored, bonus };
    const { count, ...one } = floored;
    return { type: "add", terms: [...Array.from({ length: Number(one.number ?? count ?? 1) || 0 }, () => ({ ...one, number: 2, keepHighest: true })),
            ...((bonus == null) ? [] : [bonus])] };
}
/**
 * An Action's `context.hitDie`, its creature's Hit Die outcomes (`hitDieOutcomes`), for the healing it pays with Hit
 * Point Dice (`metadata.hitDie`) to read; nothing when they change nothing, so an ordinary Action's context is unchanged.
 */
export function hitDieContext(outcomes) {
    return (outcomes && (outcomes.maximum || (outcomes.factor !== 1) || outcomes.twice || outcomes.minimumDie)) ? { hitDie: { ...outcomes } } : {};
}
/**
 * 2014: a Long Rest gives back spent Hit Dice up to half of all of them (at least one), the largest dice first (a
 * multiclass character's d10s before its d6s: what heals most later). `pools` are `{id: "hit-die.d10", value, max}`;
 * returns each one's new value by id.
 */
export function longRestHitDice(pools) {
    const dice = pools.filter(pool => String(pool.id).startsWith("hit-die."));
    let budget = Math.max(1, Math.floor(dice.reduce((total, pool) => total + (Number(pool.max) || 0), 0) / 2));
    const size = (id) => Number(/(\d+)$/.exec(id)?.[1]) || 0;
    const values = {};
    for (const pool of [...dice].sort((a, b) => size(b.id) - size(a.id))) {
        const regained = Math.min(budget, Math.max((Number(pool.max) || 0) - (Number(pool.value) || 0), 0));
        values[pool.id] = (Number(pool.value) || 0) + regained;
        budget -= regained;
    }
    return values;
}
// Slots per spell level (1st-9th) at each caster level 1-20: the 2024 multiclass spellcaster table.
const SLOTS_BY_CASTER_LEVEL = [
    [], [2], [3], [4, 2], [4, 3], [4, 3, 2], [4, 3, 3], [4, 3, 3, 1], [4, 3, 3, 2], [4, 3, 3, 3, 1],
    [4, 3, 3, 3, 2], [4, 3, 3, 3, 2, 1], [4, 3, 3, 3, 2, 1], [4, 3, 3, 3, 2, 1, 1], [4, 3, 3, 3, 2, 1, 1],
    [4, 3, 3, 3, 2, 1, 1, 1], [4, 3, 3, 3, 2, 1, 1, 1], [4, 3, 3, 3, 2, 1, 1, 1, 1], [4, 3, 3, 3, 3, 1, 1, 1, 1],
    [4, 3, 3, 3, 3, 2, 1, 1, 1], [4, 3, 3, 3, 3, 2, 2, 1, 1]
];
/**
 * 2024 caster level: every level in a full-caster class, plus half the levels in each half-caster class rounded up,
 * plus a third of the levels in each third-caster class rounded down. A single-class half caster therefore uses the same
 * table (Paladin 5 = caster 3). A third caster with no other casting class uses its own table, which is the multiclass
 * table at a third of its level rounded up, from level 3 (Eldritch Knight 7 = caster 3: four 1st- and two 2nd-level slots).
 * A 2014 half caster likewise: alone half its level rounded up, from level 2; beside another casting class rounded down.
 */
export function casterLevel(classes) {
    const casting = classes.filter(entry => ![undefined, SPELLCASTING_PROGRESSIONS.NONE, SPELLCASTING_PROGRESSIONS.PACT]
        .includes(entry.spellcasting?.progression));
    return classes.reduce((total, entry) => {
        const level = Math.max(Number(entry.level) || 0, 0);
        const progression = entry.spellcasting?.progression;
        if (progression === SPELLCASTING_PROGRESSIONS.FULL)
            return total + level;
        if (progression === SPELLCASTING_PROGRESSIONS.HALF)
            return total + Math.ceil(level / 2);
        if (progression === SPELLCASTING_PROGRESSIONS.HALF_DOWN) {
            return total + ((casting.length === 1) ? ((level >= 2) ? Math.ceil(level / 2) : 0) : Math.floor(level / 2));
        }
        if (progression === SPELLCASTING_PROGRESSIONS.THIRD) {
            return total + ((casting.length === 1) ? ((level >= 3) ? Math.ceil(level / 3) : 0) : Math.floor(level / 3));
        }
        return total;
    }, 0);
}
/**
 * A class Item's spellcasting, or its subclass's when the class has none of its own (2024 Eldritch Knight and Arcane
 * Trickster: the Fighter and Rogue cast through them). `items` are its creature's Items.
 */
export function effectiveSpellcasting(classItem, items = []) {
    const own = classItem.system?.spellcasting;
    if (own?.progression && (own.progression !== SPELLCASTING_PROGRESSIONS.NONE))
        return own;
    const subclass = items.find(entry => (entry.type === "subclass") && (entry.system?.classIdentifier === classItem.system?.identifier)
        && !!entry.system?.spellcasting?.progression && (entry.system.spellcasting.progression !== SPELLCASTING_PROGRESSIONS.NONE));
    return subclass?.system?.spellcasting ?? own ?? { progression: SPELLCASTING_PROGRESSIONS.NONE, ability: "" };
}
/** Slots for spell levels 1-9 at a caster level (nine entries, zero where none). */
export function spellSlots(level) {
    const row = SLOTS_BY_CASTER_LEVEL[Math.min(Math.max(Math.floor(level) || 0, 0), 20)] ?? [];
    return Array.from({ length: 9 }, (_, index) => row[index] ?? 0);
}
/**
 * 2024 Pact Magic from the levels of pact classes (the Warlock): 1 slot, 2 from level 2, 3 from 11, 4 from 17, all of
 * one level, half the class level rounded up and at most 5. Separate from the multiclass slots (casterLevel).
 */
export function pactMagic(classes) {
    const level = classes.filter(entry => entry.spellcasting?.progression === SPELLCASTING_PROGRESSIONS.PACT)
        .reduce((total, entry) => total + Math.max(Number(entry.level) || 0, 0), 0);
    if (!level)
        return { slots: 0, level: 0 };
    return { slots: (level >= 17) ? 4 : (level >= 11) ? 3 : (level >= 2) ? 2 : 1, level: Math.min(Math.ceil(level / 2), 5) };
}
/**
 * What an Actor's class records mean: the total level, the original (level-1) class, and spellcasting.
 * The original class is the one marked `original`, else the first. The Actor's spellcasting ability is
 * the original class's when it casts, else the first casting class's; each class keeps its own.
 */
export function deriveClassData(classes) {
    const level = classes.reduce((total, entry) => total + Math.max(Number(entry.level) || 0, 0), 0);
    const original = classes.find(entry => entry.original) ?? classes[0] ?? null;
    const casts = (entry) => !!entry?.spellcasting?.progression
        && (entry.spellcasting.progression !== SPELLCASTING_PROGRESSIONS.NONE);
    const caster = casts(original) ? original : classes.find(casts) ?? null;
    const levelForSlots = casterLevel(classes);
    // One Hit Die per class level, of that class's size; a multiclass creature holds several sizes.
    const hitDice = {};
    for (const entry of classes) {
        if (!Number(entry.hitDie))
            continue;
        const id = hitDiePoolId(Number(entry.hitDie));
        hitDice[id] = (hitDice[id] ?? 0) + Math.max(Number(entry.level) || 0, 0);
    }
    return {
        level,
        original,
        spellcasting: { casterLevel: levelForSlots, ability: caster?.spellcasting?.ability || null, slots: spellSlots(levelForSlots),
            pact: pactMagic(classes) },
        hitDice
    };
}
/**
 * A spell's own level: the lowest its slot choice names (`levelByResourceId`, which Foundry may store nested as
 * `{"spell-slot": {"6": 6}}`), or null for an Action with no slot choice (a cantrip).
 */
export function spellBaseLevel(definition) {
    const choice = definition?.configuration?.find(entry => entry?.id === "spell-slot");
    const levels = Object.values(choice?.levelByResourceId ?? {})
        .flatMap(value => ((value && (typeof value === "object")) ? Object.values(value) : [value]))
        .map(Number).filter(Number.isFinite);
    return levels.length ? Math.min(...levels) : null;
}
/**
 * 2024 Ritual (Rules Glossary): "If you have a spell prepared that has the Ritual tag, you can cast that spell as a
 * Ritual", 10 minutes longer and without a slot, so not at a higher level. Every creature's cast option (cast-options.mts):
 * its slot choice may be left unpaid. shortcut: no casting time is modelled, so it is offered only outside combat and its
 * 10 minutes are by hand; upgrade when a casting time is. `name` and `label` are its slot button's text and its choice's.
 */
export const RITUAL_CAST = Object.freeze({ slot: true, name: "WILDPATH.PROMPT.Ritual", label: "WILDPATH.PROMPT.RitualAtLevel", when: { all: [{ tagsAll: ["ritual"] }, { equals: { path: "inCombat", value: false } }] } });
/**
 * A spell cast free at `level` (a stored cast released: Contingency's spell at the level it was stored at): its slot choice
 * offers only the free option at that level (`metadata.freeCastLevel`). It keeps `levelByResourceId`, so spellBaseLevel
 * still reads the spell's own level, and its scaling `effects`, which read the casting level. A definition with no slot
 * choice (a cantrip) comes back unchanged.
 */
export function atCastLevel(definition, level) {
    const configuration = definition?.configuration;
    if (!configuration?.some(choice => choice?.id === "spell-slot"))
        return definition;
    return { ...definition, configuration: configuration.map(choice => {
            if (choice?.id !== "spell-slot")
                return choice;
            // Not a Ritual any more, whatever its own slot choice offered; its level already counted as it was stored.
            const { freeCastAs: _named, countsAs: _counted, ...metadata } = choice.metadata ?? {};
            return { ...choice, cost: { anyOf: [[]] }, metadata: { ...metadata, freeCastLevel: level } };
        }) };
}
/**
 * `flags.wildpath` keys the system writes or reads on an Item itself: a spell choice may not mark spells with one, or
 * marking a spell would change what it was granted by (an Item, or an effect: `grantedByEffect`), its source, its
 * training, its free casts, or make the spell a feature (`damageTwice`, `ignoresResistance`, `slotRecall`, `choiceFor`:
 * read from any active Item).
 */
export const RESERVED_SPELL_FLAGS = Object.freeze(["grantedBy", "grantedByEffect", "source", "training", "freeCast", "conversion", "replaced",
    "reactionPolicy", "buildCost", "spellChoice", "damageTwice", "ignoresResistance", "slotRecall", "choiceFor", "summonSource", "onceUsed",
    "grants", "grantedActions", "castingAbilities", "metamagic", "castOption", "trainingPermanent", "prerequisites", "price", "rarity", "scrollLevel", "restSwap"]);
/** A feature's spell choice read: the choice, the problem that makes it unreadable, or null without one. */
function readSpellChoice(feature) {
    const raw = feature?.flags?.wildpath?.spellChoice;
    if (!raw)
        return null;
    const fail = (reason) => `Wild Path | ${feature?.name ?? "A feature"}: flags.wildpath.spellChoice ${reason}`;
    const flag = (typeof raw.flag === "string") ? raw.flag : "";
    if (!/^[A-Za-z][\w-]*$/u.test(flag))
        return fail("needs a flag name (letters, digits, - or _).");
    if (RESERVED_SPELL_FLAGS.includes(flag))
        return fail(`may not mark "${flag}": the system uses it.`);
    const levels = Array.isArray(raw.levels) ? raw.levels.map(Number).filter(level => Number.isInteger(level) && (level >= 1) && (level <= 9)) : [];
    if (!levels.length)
        return fail("needs levels from 1 to 9.");
    const count = (raw.count === undefined) ? 1 : Number(raw.count);
    if (!Number.isInteger(count) || (count < 1))
        return fail("count must be a whole number of 1 or more.");
    return { id: feature?.id ?? "", name: feature?.name ?? "", flag, levels, count,
        costs: Array.isArray(raw.costs) ? raw.costs.map(String) : [], tagsAny: Array.isArray(raw.tagsAny) ? raw.tagsAny.map(String) : [],
        resourceId: (typeof raw.resourceId === "string") ? raw.resourceId : null };
}
/** What makes a feature's spell choice unreadable, in words; null when it has none or it reads. */
export function spellChoiceProblem(feature) {
    const choice = readSpellChoice(feature);
    return (typeof choice === "string") ? choice : null;
}
/**
 * The spell choices of a creature's active features. A malformed one is skipped, not thrown: these are read while its
 * sheet renders and its spells are used, so one bad feature would block both. Its sheet names it (`spellChoiceProblem`)
 * and an edit storing one is refused.
 */
export function spellChoices(actor) {
    return [...(actor?.items ?? [])].filter(item => item?.system?.active !== false).map(readSpellChoice)
        .filter((choice) => (choice !== null) && (typeof choice !== "string"));
}
/** A spell's mark for a choice: `true` (count 1) or its number, 1 to count; null when unmarked. */
export function spellChoiceMark(choice, spell) {
    const value = spell?.flags?.wildpath?.[choice.flag];
    if (choice.count === 1)
        return (value === true) ? true : null;
    return ((typeof value === "number") && Number.isInteger(value) && (value >= 1) && (value <= choice.count)) ? value : null;
}
/**
 * Whether a choice may mark a spell of this definition: its level is one of the choice's, it has every one of its costs, and
 * one of its `tagsAny` when it has some.
 */
export function fitsSpellChoice(choice, definition) {
    const level = spellBaseLevel(definition);
    return (level !== null) && choice.levels.includes(level)
        && choice.costs.every(capability => (definition?.costs?.allOf ?? []).some(cost => cost?.capability === capability))
        && (!choice.tagsAny.length || choice.tagsAny.some(tag => definition?.tags?.includes(tag)));
}
/** The pool a marked spell spends (`resourceId` with `{n}` and `{level}` filled in), or null when it is cast free. */
export function spellChoicePool(choice, mark, level) {
    return choice.resourceId ? choice.resourceId.replaceAll("{n}", String((mark === true) ? 1 : mark)).replaceAll("{level}", String(level)) : null;
}
/**
 * The Item updates marking or unmarking a spell for a choice, among its creature's `spells`: unmarking clears it; with
 * count 1, marking it clears the other spell of its level; with a higher count it takes the lowest free number, or
 * `{full: true}` when every number is taken.
 */
export function spellChoiceToggle(choice, spell, spells) {
    const key = `flags.wildpath.${choice.flag}`;
    if (spellChoiceMark(choice, spell) !== null)
        return { updates: [{ _id: spell.id, [key]: null }] };
    const others = spells.filter(entry => (entry !== spell) && (spellChoiceMark(choice, entry) !== null));
    if (choice.count === 1) {
        const level = spellBaseLevel(spell.system?.definition);
        return { updates: [{ _id: spell.id, [key]: true }, ...others.filter(entry => spellBaseLevel(entry.system?.definition) === level)
                    .map(entry => ({ _id: entry.id, [key]: null }))] };
    }
    const taken = new Set(others.map(entry => spellChoiceMark(choice, entry)));
    const free = Array.from({ length: choice.count }, (_, index) => index + 1).find(number => !taken.has(number));
    return free ? { updates: [{ _id: spell.id, [key]: free }] } : { full: true };
}
/**
 * Whether a creature prepares this Action (2024): a spell of 1st level or higher (one that spends a spell slot). A
 * spell a feature or item gave it (a subclass's, a wand's) is always prepared, and so is one a feature of its creature
 * has marked (`spellChoice`: a Mystic Arcanum spell is cast from its arcanum or a slot; Spell Mastery's and Signature
 * Spells' are always prepared).
 */
export function preparesSpell(item) {
    const definition = item?.system?.definition;
    return (item?.type === "action") && !item.flags?.wildpath?.grantedBy
        && !!definition?.tags?.includes("spell") && !!definition.configuration?.some(choice => choice?.id === "spell-slot")
        && !spellChoices(item.actor).some(choice => spellChoiceMark(choice, item) !== null);
}
/** A spell its creature has not prepared, so it can't cast it. */
export const isUnprepared = (item) => preparesSpell(item) && (item?.system?.prepared === false);
/**
 * Whether an Action goes on with a spell already cast rather than casting it: marked `metadata.followUp` (Dispel Evil
 * and Good's Dismissal, Produce Flame's Hurl Fire) or with a `fromCast` choice (Flame Blade's attack). One that is its
 * `spell-slot` choice is a cast at a level of its own (a Mage's or a staff's Fireball), which spends no slot.
 */
export const isFollowUp = (definition) => !!definition?.metadata?.followUp || (Array.isArray(definition?.configuration)
    && definition.configuration.some(choice => !!choice?.fromCast && (choice.id !== "spell-slot")));
/** How many spells these Items have prepared (not one switched off, as a replaced one is): one per spell, however many Items cast it (Alter Self's three). */
export function preparedSpellCount(items) {
    return new Set([...items].filter(item => preparesSpell(item) && (item.system?.active !== false) && !isUnprepared(item))
        .map(item => item.flags?.wildpath?.source?.id ?? item.id ?? item)).size;
}
/**
 * How many spells a creature's classes let it prepare: each class's table at its level (or its casting subclass's, among
 * `items`), summed, and what its rules add (`spells.prepared` Modifiers); null with no such class.
 */
export function preparedSpellLimit(classes, items = []) {
    const limits = classes.map(entry => effectiveSpellcasting(entry, items).prepared?.[(Number(entry.system?.levels) || 1) - 1])
        .filter((value) => Number.isFinite(value));
    const extra = namedValues(classes.find(entry => entry.actor)?.actor, "spells.prepared");
    return limits.length ? Math.max([...limits, ...extra].reduce((sum, value) => sum + Math.trunc(value), 0), 0) : null;
}
