/**
 * Level-up and character creation (G8, the maintainer's approved design): what one level of a class (and its
 * subclass), or a species or background at creation, gives, as the steps the level-up dialog shows; and what each
 * choice changes on the creature. Pure data: the dialog (applications/level-up.mts) asks and applies.
 */
import { casterLevel, pactMagic, preparedSpellCount, preparedSpellLimit, preparesSpell, spellSlots, SPELLCASTING_PROGRESSIONS } from "./spellcasting.mjs";
/** The classes a subclass belongs to: the one it names, and those of a subclass several may take (`classIdentifiers`). */
export function subclassClasses(system) {
    return [...new Set([...(system?.classIdentifiers ?? []), system?.classIdentifier].filter((id) => !!id))];
}
/** What a creature's copy of a subclass keeps as it follows the class `identifier`: that one, and every class it may be taken with. */
export function subclassFollowing(system, identifier) {
    return { classIdentifier: identifier, classIdentifiers: subclassClasses(system) };
}
/**
 * Which of a creature's classes (`classes`, their identifiers) a subclass several may take follows as it joins it: the one
 * it names when that is there, else its first with no subclass yet (`taken`: the classes others follow), else its first.
 * Null for a subclass of one class, and with none of them there.
 */
export function classToFollow(system, classes, taken = []) {
    if (!system?.classIdentifiers?.length)
        return null;
    const theirs = subclassClasses(system).filter(id => classes.includes(id));
    if (system.classIdentifier && theirs.includes(system.classIdentifier))
        return system.classIdentifier;
    return theirs.find(id => !taken.includes(id)) ?? theirs[0] ?? null;
}
/** The entry types the level-up dialog has a step for (applications/level-up.mts, `stepHtml`). */
export const ADVANCEMENT_TYPES = Object.freeze(["grant", "choice", "trait", "improvement", "subclass", "size", "equipment", "cantrips", "spells"]);
/**
 * What each type gives nothing without (`choice` count 0: a level that only lets one be replaced). An empty list passes: a
 * converted Item keeps the entry of a feature its source lacks, and must stay editable.
 */
const ADVANCEMENT_NEEDS = Object.freeze({
    grant: entry => !!entry.items,
    choice: entry => ((entry.count >= 1) || ((entry.count === 0) && !!entry.replacement)) && !!(entry.items || entry.pool?.subtype || entry.pool?.spellLists),
    trait: entry => !!(entry.grants?.length || entry.choices?.length),
    // Points that fit in its abilities, or OK never opens (watchForm).
    improvement: entry => (entry.points ? ((entry.points > 0) && (!!entry.feat || (((entry.abilities?.length ?? 0) * (entry.cap ?? 2)) >= entry.points)))
        : (Object.keys(entry.fixed ?? {}).length > 0)),
    size: entry => !!entry.sizes,
    equipment: entry => !!entry.options,
    cantrips: entry => (entry.count >= 1) && !!entry.pool?.spellLists,
    spells: entry => (entry.count >= 1) && !!entry.pool?.spellLists
});
/** The trait kinds that are a creature's `training` lists. */
const TRAINING_LISTS = ["armor", "weapons", "tools", "masteries", "languages"];
/**
 * What keeps a typed `advancement` list from being stored: each problem's key in the item sheet's Advancement copy, and its
 * data. It checks what the level-up dialog reads without looking: the levels, the types, the lists, what each type needs,
 * and the ability and trait keys (`abilities`, `skills`: the system's). A trait kind of its own (`storm:fire`) counts when
 * the Item's `ruleElements` read it (`{training:storm}`).
 */
export function advancementProblems(advancement, { abilities, skills, ruleElements = [] }) {
    if (!Array.isArray(advancement))
        return [{ key: "NotList", data: {} }];
    const list = (value, every) => (value === undefined) || (value === null) || (Array.isArray(value) && value.every(every));
    const text = (value) => typeof value === "string";
    const item = (value) => text(value) && /(?:^|\.)Item\.[^.\s]+$/u.test(value);
    const whole = (value) => (value === undefined) || (value === null) || Number.isInteger(value);
    const rules = JSON.stringify(ruleElements);
    const gives = (key) => {
        const [kind = "", ...rest] = key.split(":");
        const value = rest.join(":");
        if (!value || value.endsWith("*"))
            return false;
        if ((kind === "skills") || (kind === "expertise"))
            return skills.includes(value);
        if (kind === "saves")
            return abilities.includes(value);
        return TRAINING_LISTS.includes(kind) || Object.hasOwn(TRAIT_RULES, kind) || rules.includes(`"{training:${kind}}"`);
    };
    const checks = { items: item, grants: text, abilities: text, sizes: text,
        choices: choice => (choice?.count >= 1) && Number.isInteger(choice.count) && Array.isArray(choice.pool) && choice.pool.length && choice.pool.every(text),
        options: option => Array.isArray(option?.items) && option.items.every((row) => Array.isArray(row?.uuids) && row.uuids.length && row.uuids.every(item)) };
    return advancement.flatMap((entry, index) => {
        const n = index + 1;
        if (!entry || (typeof entry !== "object") || Array.isArray(entry))
            return [{ key: "NotEntry", data: { n } }];
        const wrong = [
            ...Object.entries(checks).filter(([field, every]) => !list(entry[field], every)).map(([field]) => field),
            ...["count", "points", "cap", "max"].filter(field => !whole(entry[field])),
            ...((!entry.fixed || ((typeof entry.fixed === "object") && Object.values(entry.fixed).every(value => Number.isInteger(value) && (value > 0)))) ? [] : ["fixed"]),
            ...["spellLists", "tagsAll"].filter(field => !list(entry.pool?.[field], text)).map(field => `pool.${field}`)
        ];
        // Its fields' contents, once they are lists of the right kind.
        const needs = ADVANCEMENT_NEEDS[entry.type];
        const abilityKeys = wrong.length ? [] : [...(entry.abilities ?? []), ...Object.keys(entry.fixed ?? {})];
        const traitKeys = wrong.length ? [] : [...(entry.grants ?? []), ...(entry.choices ?? []).flatMap((choice) => poolOptions(choice.pool, { skills }))];
        return [
            ...((Number.isInteger(entry.level) && (entry.level >= 0)) ? [] : [{ key: "Level", data: { n } }]),
            ...(ADVANCEMENT_TYPES.includes(entry.type) ? [] : [{ key: "Type", data: { n, types: ADVANCEMENT_TYPES.join(", ") } }]),
            ...wrong.map(field => ({ key: field === "items" ? "Items" : "List", data: { n, field } })),
            ...((wrong.length || !needs || needs(entry)) ? [] : [{ key: `Needs.${entry.type}`, data: { n } }]),
            ...abilityKeys.filter(key => !abilities.includes(key)).map(key => ({ key: "Ability", data: { n, key, abilities: abilities.join(", ") } })),
            ...traitKeys.filter(key => !gives(key)).map(key => ({ key: "Trait", data: { n, key } }))
        ];
    });
}
/**
 * The 2024 languages (dnd5e's keys): the standard ones a character may pick at creation, and the rare ones (Primordial
 * with its four dialects). A creature's languages are its `training.languages`; "standard" stands for every standard
 * language, "rare" for every rare one, "telepathy" for its Telepathy.
 */
export const LANGUAGES = Object.freeze({
    standard: Object.freeze(["common", "sign", "draconic", "dwarvish", "elvish", "giant", "gnomish", "goblin", "halfling", "orc"]),
    rare: Object.freeze(["abyssal", "celestial", "deep", "druidic", "infernal", "primordial", "aquan", "auran", "ignan", "terran",
        "sylvan", "cant", "undercommon", "aarakocra", "gith", "gnoll"])
});
/** The 2024 weapons by category, for a Weapon Mastery choice ("masteries:martial:*"). */
export const WEAPONS = Object.freeze({
    simple: ["club", "dagger", "greatclub", "handaxe", "javelin", "light-hammer", "mace", "quarterstaff", "sickle", "spear", "dart",
        "light-crossbow", "shortbow", "sling"],
    martial: ["battleaxe", "flail", "glaive", "greataxe", "greatsword", "halberd", "lance", "longsword", "maul", "morningstar", "pike",
        "rapier", "scimitar", "shortsword", "trident", "warhammer", "war-pick", "whip", "blowgun", "hand-crossbow", "heavy-crossbow",
        "longbow", "musket", "pistol"]
});
/** Those that are Ranged weapons; the rest are Melee weapons ("masteries:melee:*"). */
const RANGED_WEAPONS = new Set(["dart", "light-crossbow", "shortbow", "sling", "blowgun", "hand-crossbow",
    "heavy-crossbow", "longbow", "musket", "pistol"]);
/**
 * The 2024 tools by key (dnd5e's): `category` as a choice names it ("tools:music:*"; the kits and the rest are `other`), and
 * the `name` rules call it by (`tool.smith's tools`, `proficientTool`). The sheets' names are `WILDPATH.TOOLS.<key>`.
 */
export const TOOLS = Object.freeze(Object.fromEntries(Object.entries({
    art: { alchemist: "alchemist's supplies", brewer: "brewer's supplies", calligrapher: "calligrapher's supplies", carpenter: "carpenter's tools",
        cartographer: "cartographer's tools", cobbler: "cobbler's tools", cook: "cook's utensils", glassblower: "glassblower's tools",
        jeweler: "jeweler's tools", leatherworker: "leatherworker's tools", mason: "mason's tools", painter: "painter's supplies",
        potter: "potter's tools", smith: "smith's tools", tinker: "tinker's tools", weaver: "weaver's tools", woodcarver: "woodcarver's tools" },
    game: { dice: "dice", chess: "dragonchess", card: "playing cards", "three-dragon-ante": "three-dragon ante" },
    music: { bagpipes: "bagpipes", drum: "drum", dulcimer: "dulcimer", flute: "flute", horn: "horn", lute: "lute", lyre: "lyre",
        panflute: "pan flute", shawm: "shawm", viol: "viol" },
    other: { disg: "disguise kit", forg: "forgery kit", herb: "herbalism kit", navg: "navigator's tools", pois: "poisoner's kit", thief: "thieves' tools" }
}).flatMap(([category, tools]) => Object.entries(tools).map(([key, name]) => [key, { category, name }]))));
/** A tool's key from its key or its name, in any case; one not in TOOLS (a homebrew tool) is its own name, in lower case. */
export function toolKey(tool) {
    const text = String(tool ?? "").trim().toLowerCase().replace(/’/gu, "'");
    return Object.hasOwn(TOOLS, text) ? text : (Object.keys(TOOLS).find(key => TOOLS[key].name === text) ?? text);
}
/**
 * The steps of reaching `level` (0: a species or background at creation): its entries, without those for the other
 * kind of class (an original class's `primary` entries, a multiclass's `secondary` ones).
 */
export function levelSteps(advancement, level, { original = true } = {}) {
    return advancement.filter(entry => (Number(entry.level) || 0) === level)
        .filter(entry => !entry.classRestriction || (entry.classRestriction === (original ? "primary" : "secondary")))
        .map(entry => ({ kind: entry.type, title: entry.title ?? null, entry }));
}
/** Items whose levels are their creature's character level, not a class's own. */
export const ORIGIN_TYPES = new Set(["species", "background"]);
/** A casting class's own spells at `level`: its cantrips, and the spells its levels alone give it slots for (null: none); null without a list. */
function classPools({ system: { identifier, spellcasting } }, level) {
    if (!identifier || !spellcasting?.progression || (spellcasting.progression === SPELLCASTING_PROGRESSIONS.NONE))
        return null;
    const levels = [{ id: identifier, level, spellcasting: { progression: spellcasting.progression } }];
    const maxSpellLevel = Math.max(spellSlots(casterLevel(levels)).filter(Boolean).length, pactMagic(levels).level);
    return { cantrips: { spellLists: [identifier], spellLevel: 0 }, spells: maxSpellLevel ? { spellLists: [identifier], maxSpellLevel } : null };
}
/**
 * What a casting class learns at `level`: the cantrips its table adds, and the spells its spellbook gains (or, without
 * one, its prepared spells), from its own list up to the highest slot its levels alone give it. A multiclass caster
 * learns each class's spells as if it had only that class (2024). A class that replaces one at each level (`swaps`) may do so
 * from its second on, also where it learns none.
 */
export function spellSteps(item, level) {
    const pools = classPools(item, level);
    if (!pools)
        return [];
    const { spellcasting = {} } = item.system;
    const gained = (table = []) => (table[level - 1] ?? 0) - (table[level - 2] ?? 0);
    const step = (kind, gain, pool) => {
        const count = Math.max(gain, 0);
        const replacement = (level > 1) && (spellcasting.swaps?.[kind] === "level");
        return (count || replacement) ? [{ kind, title: null, entry: { type: kind, count, ...(replacement ? { replacement } : {}), pool } }] : [];
    };
    return [...step("cantrips", gained(spellcasting.cantrips), pools.cantrips),
        ...(pools.spells ? step("spells", gained(spellcasting.spellbook?.length ? spellcasting.spellbook : spellcasting.prepared), pools.spells) : [])];
}
/**
 * The spells of some class lists a creature picked itself (cantrips, or those it prepares), one per spell with its Items
 * together, by level and name: what a class may replace. Not one something gave it (always prepared), nor one switched off.
 * shortcut: a spell on two of its classes' lists counts for either; upgrade when a spell keeps its class.
 */
export function ownSpells(items, spellLists, { cantrips = false } = {}) {
    const picked = [...items].filter(({ type, system, flags }) => (type === "action") && (system?.active !== false)
        && !flags?.wildpath?.grantedBy && !flags?.wildpath?.grantedByEffect);
    const spells = new Map();
    for (const item of picked) {
        const { tags, metadata } = item.system?.definition ?? {};
        if (!tags?.includes("spell") || !metadata?.spellLists?.some(list => spellLists.includes(list)))
            continue;
        const level = Number(metadata.spellLevel);
        if (cantrips ? (level !== 0) : (!(level > 0) || !preparesSpell(item)))
            continue;
        const id = item.flags?.wildpath?.source?.id;
        // Its Item by hand (Moonbeam's Move) has no lists of its own.
        if (!spells.has(id ?? item.id))
            spells.set(id ?? item.id, { name: item.name.replace(/ \(.*\)$/u, ""), level, prepared: item.system?.prepared !== false,
                items: id ? picked.filter(other => other.flags?.wildpath?.source?.id === id) : [item] });
    }
    return [...spells.values()].sort((a, b) => (a.level - b.level) || a.name.localeCompare(b.name));
}
/**
 * The cantrips and prepared spells a creature's classes let it replace after a Long Rest (`spellcasting.swaps`): those it
 * `picked`, how many it may have (`count`, with those its tables still leave open) and how many of them may be new (`changes`).
 * A spell another of its classes could have picked too counts for a class only while that class's table has room.
 * shortcut: which of those are whose is a guess; upgrade when a spell keeps its class.
 */
export function spellSwapsOf(items) {
    const all = [...items];
    const classes = all.filter(item => (item.type === "class") && (item.system.active !== false));
    const limit = preparedSpellLimit(classes, all) ?? 0;
    let free = Math.max(limit - preparedSpellCount(all), 0);
    const taken = new Set();
    const asked = new Set();
    const fits = ({ level }, pool) => level <= (pool.maxSpellLevel ?? 0);
    return classes.flatMap(owner => ["cantrips", "spells"].flatMap((kind) => {
        const when = owner.system.spellcasting?.swaps?.[kind] ?? "";
        const level = Number(owner.system.levels) || 1;
        const pool = classPools(owner, level)?.[kind];
        if (!when.startsWith("longRest") || !pool)
            return [];
        asked.add(owner);
        const others = classes.flatMap(other => (!asked.has(other) && classPools(other, Number(other.system.levels) || 1)?.[kind]) || []);
        const shared = (spell) => others.some(other => fits(spell, other)
            && spell.items.some(({ system }) => system.definition?.metadata?.spellLists?.includes(other.spellLists[0])));
        const own = ownSpells(all, pool.spellLists, { cantrips: kind === "cantrips" }).filter(spell => fits(spell, pool) && !taken.has(spell.items[0]));
        const now = own.filter(spell => (kind === "cantrips") || spell.prepared);
        const table = owner.system.spellcasting?.[(kind === "cantrips") ? "cantrips" : "prepared"]?.[level - 1] ?? 0;
        const sole = now.filter(spell => !shared(spell));
        const picked = [...sole, ...now.filter(shared).slice(0, Math.max(table - sole.length, 0))];
        for (const { items: [first] } of picked)
            taken.add(first);
        const open = Math.min(Math.max(table - picked.length, 0), (kind === "cantrips") ? Infinity : free);
        if (kind === "spells")
            free -= open;
        const count = picked.length + open;
        return count ? [{ owner, kind, picked, held: own.filter(spell => !now.includes(spell)),
                pool: ((kind === "spells") && owner.system.spellcasting?.spellbook?.length) ? null : pool, count,
                changes: (when === "longRestAll") ? count : Math.min(open + 1, count) }] : [];
    }));
}
/**
 * The steps applying `level` of `item` brings. A class level brings its own, its spells' and its subclasses' steps at that level, and
 * its creature's species' and background's at the character level it reaches (a Tiefling's cantrip at 1st, its spells at
 * 3rd and 5th; a Dragonborn's flight at 5th). A species or background added to a creature that already has levels
 * (`otherLevels`) brings every level of it up to theirs. Each step names the Item it comes from (`source`) when that is
 * not `item`.
 */
export function stepsForLevel(item, level, { original = true, otherLevels = 0, subclasses = [], origins = [] } = {}) {
    const own = (source, at, options = {}) => levelSteps(source.system.advancement ?? [], at, options);
    if (ORIGIN_TYPES.has(item.type))
        return Array.from({ length: otherLevels + 1 }, (_, at) => own(item, at)).flat();
    if (item.type !== "class")
        return own(item, level, { original });
    return [...own(item, level, { original }), ...spellSteps(item, level),
        ...subclasses.flatMap(subclass => own(subclass, level).map(step => ({ ...step, source: subclass }))),
        ...origins.flatMap(origin => own(origin, otherLevels + level).map(step => ({ ...step, source: origin })))];
}
/** Where content comes from, each a world setting (`source<Gate>`) that offers it in the level-up dialog or not. */
export const SOURCE_GATES = Object.freeze(["core2014", "core2024", "supplement", "ua", "thirdParty"]);
const CORE_PACKAGES = new Set(["wildpath", "wildpath-dnd-players-handbook", "wildpath-dnd-dungeon-masters-guide", "wildpath-dnd-monster-manual"]);
/**
 * Which gate a compendium entry's source (`flags.wildpath.source`) falls under, from the package holding it: the SRD and
 * the core books by their rules (2014, 2024); another local book module (`wildpath-…`) a supplement; Unearthed Arcana
 * by its book's name; a third-party book (Humblewood: `source.thirdParty`), and anything WildPath did not convert, third-party.
 */
export function sourceGate(source, packageName) {
    if (!source?.system || source.thirdParty)
        return "thirdParty";
    if (/Unearthed Arcana|\bUA\b/i.test(String(source.book ?? "")))
        return "ua";
    if (CORE_PACKAGES.has(String(packageName ?? "")))
        return (source.rules === "2014") ? "core2014" : "core2024";
    return String(packageName ?? "").startsWith("wildpath-") ? "supplement" : "thirdParty";
}
/**
 * A choice's pool against what its creature already has (Items by their compendium source): the options it may still
 * pick, and the ones it has that it may replace (an active Item from the pool: a Fighting Style, an Invocation, a
 * Maneuver, an infusion it knows).
 */
export function choiceOptions(pool, items) {
    const owned = [...items].filter(item => (item.system?.active !== false) && pool.includes(String(item._stats?.compendiumSource ?? "")))
        .map(item => ({ id: item.id, name: item.name, source: String(item._stats.compendiumSource) }));
    const have = new Set(owned.map(item => item.source));
    return { options: pool.filter(uuid => !have.has(uuid)), owned: owned.map(({ id, name }) => ({ id, name })) };
}
/**
 * A spell choice's options (`pool.spellLists`, and `pool.spellLevel`: Magic Initiate, or `pool.maxSpellLevel`: a class's
 * spells; `pool.minSpellLevel` and `pool.tagsAll` too), one per spell: its Items taken together (Produce Flame's Cast and Hurl Fire, Moonbeam's Move) from the first
 * package that has it, their uuids the option's value, comma-joined; by spell level, then name. Not one whose Items its
 * creature already has (`owned`: compendium sources). A homebrew spell has no source id: each is a spell of its own. So is
 * a renamed copy in one of the world's compendiums, which keeps the source id; a book may name the SRD's spell otherwise.
 * `spellLists` null is any list, or none.
 */
export function spellChoiceOptions(entries, pool, owned) {
    const all = [...entries];
    const { spellLists = [], spellLevel = 0, minSpellLevel = 1, maxSpellLevel, tagsAll = [] } = pool ?? {};
    const fits = (level) => (maxSpellLevel ? ((level >= minSpellLevel) && (level <= maxSpellLevel)) : (level === spellLevel));
    const spells = new Map();
    const baseName = (name) => name.replace(/ \(.*\)$/u, "");
    const inWorld = (uuid) => uuid.startsWith("Compendium.world.");
    const nameKey = (id, name) => `${id}|${baseName(name)}`;
    const published = new Set(all.filter(entry => !inWorld(entry.uuid)).map(entry => nameKey(entry.flags?.wildpath?.source?.id ?? "", entry.name)));
    // An Item by hand of a spell (Moonbeam's Move) has no level or lists of its own: it comes with the spell's others.
    const byHand = new Map();
    const keyOf = (uuid, id) => `${uuid.split(".Item.")[0]}:${id}`;
    for (const entry of all) {
        const metadata = entry.system?.definition?.metadata;
        const { id, type, castBy } = entry.flags?.wildpath?.source ?? {};
        if (id && !metadata && (type === "spell") && !castBy) {
            const key = keyOf(entry.uuid, id);
            byHand.set(key, [...(byHand.get(key) ?? []), entry]);
            continue;
        }
        const level = Number(metadata?.spellLevel);
        if (!fits(level) || (spellLists && !metadata?.spellLists?.some(list => spellLists.includes(list))))
            continue;
        if (!tagsAll.every(tag => entry.system?.definition?.tags?.includes(tag)))
            continue;
        // One package's copy: the first's (the SRD's Fire Bolt, not the PHB's as well).
        const spell = !id ? entry.uuid : (inWorld(entry.uuid) && !published.has(nameKey(id, entry.name))) ? nameKey(id, entry.name) : id;
        const known = spells.get(spell);
        if (known && (known.items[0].uuid.split(".Item.")[0] !== entry.uuid.split(".Item.")[0]))
            continue;
        spells.set(spell, { id: id || entry.uuid, level, items: [...(known?.items ?? []), entry] });
    }
    return [...spells.values()].map(({ id, level, items }) => ({ level, items: [...items, ...(byHand.get(keyOf(items[0].uuid, id)) ?? [])] }))
        .filter(({ items }) => !items.some(item => owned.has(item.uuid)))
        .map(({ level, items }) => ({ value: items.map(item => item.uuid).join(","), label: baseName(items[0].name), level }))
        .sort((a, b) => (a.level - b.level) || a.label.localeCompare(b.label));
}
/**
 * A choice's options as one per source document (a Rune Knight's Cloud Rune: its Invoke and Inscribe Items together), in
 * pool order: each group's uuids comma-joined. `sourceOf` names an option's source (its package and source id).
 */
export function groupedOptions(uuids, sourceOf) {
    const groups = new Map();
    for (const uuid of uuids) {
        const key = sourceOf(uuid) ?? uuid;
        groups.set(key, [...(groups.get(key) ?? []), uuid]);
    }
    return [...groups.values()].map(group => group.join(","));
}
/**
 * The changes a creature's Items allow after a Long Rest: each feature's `restSwap`, the Item its picks are recorded on
 * (`owner`: itself, or the class that gave it), those picks (`picked`: that Item's trait keys of the pool's kind, one the pool
 * no longer has too), what it offers besides, and how many may change. Nothing for a feature with no picks recorded.
 */
export function restSwapsOf(items, { skills }) {
    const all = [...items];
    const kindOf = (key) => key.split(":")[0];
    return all.flatMap(feature => {
        const { restSwap, grantedBy } = feature.flags?.wildpath ?? {};
        if (!restSwap?.pool?.length || (feature.system?.active === false))
            return [];
        const kinds = new Set(restSwap.pool.map(kindOf));
        for (const owner of [feature, all.find(item => item.id === grantedBy)]) {
            const picked = (owner?.flags?.wildpath?.training ?? []).filter(key => kinds.has(kindOf(key)) && !key.endsWith("*"));
            if (owner && picked.length)
                return [{ feature, owner, picked, options: poolOptions(restSwap.pool, { skills }).filter(key => !picked.includes(key)),
                        count: Math.min(restSwap.count ?? picked.length, picked.length) }];
        }
        return [];
    });
}
/**
 * The prerequisites a creature doesn't meet, by key (none: it may take it). `level` is its character level for a feat,
 * the class's for a class option (an Invocation: `level` in `facts`). Something it already has is left out unless
 * repeatable (`identifier`). Text it can't check (`text`) is not unmet.
 */
export function unmetPrerequisites(prerequisites, facts, { identifier = null } = {}) {
    const unmet = [];
    const p = prerequisites ?? {};
    if (p.level && (facts.level < p.level))
        unmet.push("level");
    if (p.items?.some(key => ![key].flat().some(each => facts.identifiers.has(each))))
        unmet.push("items");
    if (p.abilities?.length && !p.abilities.some(({ ability, min }) => (facts.abilities[ability] ?? 0) >= min))
        unmet.push("abilities");
    if (p.training?.armor && !(facts.training.armor ?? []).includes(p.training.armor))
        unmet.push("training");
    if (p.training?.weapons && !(facts.training.weapons ?? []).some(key => key === p.training.weapons || key.startsWith(`${p.training.weapons}`)))
        unmet.push("training");
    if (p.spellcasting && !facts.spellcasting)
        unmet.push("spellcasting");
    if (p.classLevel && ((facts.classLevels[p.classLevel.class] ?? 0) < p.classLevel.min))
        unmet.push("classLevel");
    if (identifier && !p.repeatable && facts.identifiers.has(identifier))
        unmet.push("repeatable");
    return unmet;
}
/** 2024 hit points for a class level: the Hit Die's maximum at a character's first level, else its average rounded up, plus the Fortitude modifier; at least 1. */
export function hitPointsForLevel({ hitDie, first, fortitude }) {
    return Math.max(1, (first ? hitDie : Math.floor(hitDie / 2) + 1) + fortitude);
}
/**
 * The keys a choice offers: `skills:*` (or `expertise:*`) is every skill, `masteries:martial:*` every martial weapon,
 * `masteries:*` every weapon, `masteries:melee:*` every Melee weapon, `tools:*` every tool, `tools:music:*` every instrument, the rest as they are.
 */
export function poolOptions(pool, { skills }) {
    return [...new Set(pool.flatMap(key => {
            if (key === "skills:*")
                return skills.map(skill => `skills:${skill}`);
            if (key === "expertise:*")
                return skills.map(skill => `expertise:${skill}`);
            // Languages: every one, the standard ones, or the rare ones.
            const pick = { "languages:*": [...LANGUAGES.standard, ...LANGUAGES.rare], "languages:standard:*": LANGUAGES.standard,
                "languages:rare:*": LANGUAGES.rare }[key];
            if (pick)
                return pick.map(language => `languages:${language}`);
            if ((key === "masteries:*") || (key === "masteries:melee:*"))
                return Object.values(WEAPONS).flat()
                    .filter(weapon => (key === "masteries:*") || !RANGED_WEAPONS.has(weapon)).map(weapon => `masteries:${weapon}`);
            const tools = /^tools:(?:(\w+):)?\*$/.exec(key);
            if (tools)
                return Object.keys(TOOLS).filter(tool => !tools[1] || (TOOLS[tool].category === tools[1])).map(tool => `tools:${tool}`);
            const match = /^(masteries|weapons):(simple|martial):\*$/.exec(key);
            if (match)
                return (WEAPONS[match[2]] ?? []).map(weapon => `${match[1]}:${weapon}`);
            return [key];
        }))];
}
/**
 * What trait keys change on a creature (`system` its data): a skill proficient (expertise kept), a save proficient,
 * a training list with the name added. Returns update paths.
 */
export function traitUpdates(keys, system) {
    const updates = {};
    const training = (system.training ?? {});
    const lists = {};
    for (const key of keys) {
        const [kind, ...rest] = key.split(":");
        const value = rest.join(":");
        if (!kind || !value || value.endsWith("*"))
            continue;
        if ((kind === "skills") || (kind === "expertise")) {
            const current = Number(system.skills?.[value]?.proficiency) || 0;
            updates[`system.skills.${value}.proficiency`] = Math.max(current, (kind === "expertise") ? 2 : 1);
        }
        else if (kind === "saves")
            updates[`system.abilities.${value}.saveProficient`] = true;
        else if (TRAINING_LISTS.includes(kind))
            (lists[kind] ??= new Set(training[kind] ?? [])).add(value);
    }
    for (const [kind, names] of Object.entries(lists))
        updates[`system.training.${kind}`] = [...names];
    return updates;
}
/**
 * Trait keys merged into a creature's prepared data in place (G8): what its Items give it (`flags.wildpath.training`)
 * over its own. A skill proficient (`expertise:` its Expertise), a save proficient, a training list with the name
 * added. Nothing is written: losing the Item loses what it gave.
 */
export function mergeTraining(system, keys) {
    const skills = (system.skills ?? {});
    const abilities = (system.abilities ?? {});
    const training = (system.training ??= {});
    for (const key of keys) {
        const [kind, ...rest] = String(key).split(":");
        const value = rest.join(":");
        if (!kind || !value || value.endsWith("*"))
            continue;
        const skill = skills[value];
        if (((kind === "skills") || (kind === "expertise")) && skill) {
            skill.proficiency = Math.max(Number(skill.proficiency) || 0, (kind === "expertise") ? 2 : 1);
        }
        else if ((kind === "saves") && abilities[value])
            abilities[value].saveProficient = true;
        else if (TRAINING_LISTS.includes(kind))
            training[kind] = [...new Set([...(training[kind] ?? []), value])];
    }
}
/** A recorded trait's damage and condition keys (dnd5e's `dr:`, `di:`, `dv:`, `ci:`) as the rule elements they mean. */
const TRAIT_RULES = Object.freeze({ dr: "GrantResistance", di: "GrantImmunity", dv: "GrantVulnerability",
    ci: "ConditionImmunity" });
/**
 * The rules an Item's recorded training gives (`flags.wildpath.training`): a Dwarf's Resistance to Poison, a Dragonborn's
 * chosen Resistance, Draconic Sorcery's. Its skills and proficiencies are `mergeTraining`'s; these are its creature's
 * damage and condition grants, which it holds like any other rule.
 */
export function trainingRuleElements(keys = []) {
    return keys.flatMap((key) => {
        const [kind, value] = String(key).split(":");
        const type = TRAIT_RULES[kind ?? ""];
        if (!type || !value || value.endsWith("*"))
            return [];
        return [{ schemaVersion: 1, id: `training-${kind}-${value}`, type,
                data: type === "ConditionImmunity" ? { conditions: [value] } : { damageTypes: [value] } }];
    });
}
/** The placeholder a rule's `data` names a recorded choice of its own Item with: `{training:<kind>}`. */
const RECORDED_CHOICE = /^\{training:([^}]+)\}$/u;
/** Rules found to name no recorded choice: every reading of a creature asks, and a changed rule is a new object. */
const WITHOUT_CHOICES = new WeakSet();
/**
 * An Item's rules with its recorded choices filled in: in any array of a rule's `data`, `"{training:<kind>}"` becomes
 * the values its `flags.wildpath.training` records under that kind (`adept:fire` gives `fire`), as `{item}` names the
 * Item itself elsewhere. A rule whose placeholder has nothing recorded yet (the choice not made, or still pending: `*`)
 * is dropped, since an empty list would often mean "all" (every damage type). Other rules are returned as they are.
 */
export function withRecordedChoices(rules = [], keys = []) {
    const recorded = (kind) => keys.map(key => String(key).split(":")).filter(([entry, ...rest]) => (entry === kind)
        && rest.join(":") && !rest.join(":").endsWith("*")).map(([, ...rest]) => rest.join(":"));
    let missing = false;
    const fill = (value) => {
        if (Array.isArray(value))
            return value.flatMap(entry => {
                const kind = (typeof entry === "string") ? RECORDED_CHOICE.exec(entry)?.[1] : undefined;
                if (kind === undefined)
                    return [fill(entry)];
                const values = recorded(kind);
                if (!values.length)
                    missing = true;
                return values;
            });
        if (value && (typeof value === "object"))
            return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, fill(entry)]));
        return value;
    };
    return rules.flatMap(rule => {
        if (WITHOUT_CHOICES.has(rule))
            return [rule];
        if (!JSON.stringify(rule?.data ?? null).includes("{training:")) {
            if (rule)
                WITHOUT_CHOICES.add(rule);
            return [rule];
        }
        missing = false;
        const data = fill(rule.data);
        return missing ? [] : [{ ...rule, data }];
    });
}
/** An ability increase (2024): each chosen ability raised by its points, never above `cap` points each or `max` in all (one past it keeps its score). A point past `max` is not spent, so the next ability can have it. */
export function improvementUpdates(increases, system, { cap = 2, points = 2, max = 20 } = {}) {
    const updates = {};
    let spent = 0;
    for (const [ability, amount] of Object.entries(increases)) {
        const add = Math.min(Math.max(Math.floor(Number(amount) || 0), 0), cap, points - spent);
        if (!add)
            continue;
        const score = Number(system.abilities?.[ability]?.value) || 10;
        const raised = Math.max(score, Math.min(score + add, max));
        spent += raised - score;
        updates[`system.abilities.${ability}.value`] = raised;
    }
    return updates;
}
/** What `items` added to each ability score, together, as a level-up recorded it on them (`flags.wildpath.increases`). */
export function increasesOf(items) {
    const sum = {};
    for (const item of items) {
        const { increases } = item.flags?.wildpath ?? {};
        for (const [ability, value] of Object.entries(increases ?? {}))
            sum[ability] = (sum[ability] ?? 0) + (Number(value) || 0);
    }
    return sum;
}
/**
 * A creature's stored `pools` after a level: what the level adds to a maximum is there to spend, as its Hit Points are.
 * `before` and `after` are the pools' maxima by id; one not in `before` is new and started as its grant says. Also what
 * was `added` to each.
 */
export function raisedPools(pools, before, after) {
    const added = [];
    const raised = pools.map(pool => {
        const [old, now] = [before[pool.id], after[pool.id]];
        if ((old === undefined) || (now === undefined) || (now <= old))
            return pool;
        const value = Math.min(Math.min(pool.value, old) + now - old, now);
        if (value <= pool.value)
            return pool;
        added.push({ id: pool.id, value: value - pool.value });
        return { ...pool, value };
    });
    return { pools: raised, added };
}
/** The levels recorded on a class, those below `level`. */
export const levelRecords = (item, level = Infinity) => (item.flags?.wildpath?.levelUps ?? []).filter(record => record.level < level);
/**
 * The record of a class's level that can be undone: its present one, when no other class's level was recorded later. Else
 * null. Levels typed above or below a record don't count.
 */
export function undoableLevel(item, items) {
    const last = levelRecords(item).at(-1);
    if (!last || (last.level !== item.system.levels))
        return null;
    const later = [...items].some(entry => (entry.type === "class") && levelRecords(entry, (Number(entry.system.levels) || 0) + 1).some(({ order }) => order > last.order));
    return later ? null : last;
}
/** Multiclassing (2024): the classes whose primary abilities are below 13 (all of them, or one when `all` is false). */
export function multiclassShortfalls(classes, scores) {
    return classes.filter(({ primaryAbility }) => {
        const abilities = primaryAbility?.abilities ?? [];
        const met = (ability) => (scores[ability] ?? 10) >= 13;
        return abilities.length > 0 && !(primaryAbility?.all === false ? abilities.some(met) : abilities.every(met));
    }).map(entry => entry.name);
}
/** 2024 ability score generation: the standard array, and point buy's costs (27 points, scores 8 to 15). */
export const STANDARD_ARRAY = Object.freeze([15, 14, 13, 12, 10, 8]);
export const POINT_BUY = Object.freeze({ budget: 27, costs: Object.freeze({ 8: 0, 9: 1, 10: 2, 11: 3, 12: 4, 13: 5, 14: 7, 15: 9 }) });
/** The points `scores` cost to buy, or null when one is outside 8 to 15. */
export function pointBuySpent(scores) {
    let spent = 0;
    for (const score of scores) {
        const cost = POINT_BUY.costs[score];
        if (cost === undefined)
            return null;
        spent += cost;
    }
    return spent;
}
/** Whether `scores` use each value of `pool` exactly once (a standard array, or rolled scores). */
export function usesPool(scores, pool) {
    const sorted = (list) => [...list].sort((a, b) => a - b).join(",");
    return (scores.length === pool.length) && (sorted(scores) === sorted(pool));
}
