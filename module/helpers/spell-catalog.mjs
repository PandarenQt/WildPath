import { sourceGate, spellChoiceOptions } from "./level-up.mjs";
const offersCompendiumSpells = (choice) => choice?.optionsFrom?.type === "compendiumSpells";
const listed = (definition) => (Array.isArray(definition?.configuration) ? definition.configuration : []);
/** Every compendium Item's index entry, and whether this world offers its source (its source settings; all of them by default). */
export async function offeredEntries(game = globalThis.game) {
    const all = [];
    for (const pack of game.packs ?? []) {
        if (pack.documentName !== "Item")
            continue;
        for (const entry of await pack.getIndex({ fields: ["flags.wildpath.source", "flags.wildpath.prerequisites", "system.classIdentifier", "system.classIdentifiers",
                "system.definition.metadata.spellLists", "system.definition.metadata.spellLevel", "system.definition.tags"] })) {
            const gate = sourceGate(entry.flags?.wildpath?.source, pack.metadata?.packageName ?? "");
            all.push({ entry, offered: game.settings.get("wildpath", `source${gate.replace(/^./, letter => letter.toUpperCase())}`) !== false });
        }
    }
    return all;
}
/** Whether an entry is a spell itself: not one an object or a feature casts (a wand's, `castBy`), nor a feature with a spell level. */
const isSpellItself = ({ flags }) => !flags?.wildpath?.source?.castBy && ((flags?.wildpath?.source?.type ?? "spell") === "spell");
/**
 * The spells this world's compendiums offer, once loaded. An Action is read at once, and a compendium's index only after
 * asking the server, so a client loads it as it first prepares an Item with such a choice (WildPathItem#prepareDerivedData).
 * shortcut: a spell added to a compendium later is offered after a reload; read the packs' own indexes when that matters.
 */
let catalog = null;
let loading = null;
/** Each pool's options, worked out once: an Action bar reads its Actions often, and a catalog has thousands of entries. */
const worked = new Map();
export function loadSpellCatalog(game) {
    loading ??= offeredEntries(game).then(entries => {
        catalog = entries.filter(({ entry, offered }) => offered && isSpellItself(entry)).map(({ entry }) => entry);
        worked.clear();
    }).catch(error => {
        loading = null;
        globalThis.console.warn("Wild Path | The compendiums' spells could not be listed", error);
    });
    return loading;
}
/** Whether an Item's Action, or one a rule of it runs, offers the compendiums' spells. */
export function wantsSpellCatalog(system) {
    return listed(system?.definition).some(offersCompendiumSpells)
        || [...(system?.ruleElements ?? [])].some(rule => listed(rule?.data?.action).some(offersCompendiumSpells));
}
/**
 * A choice of the compendiums' spells (`optionsFrom: {type: "compendiumSpells", lists?, school?, level?, minLevel?,
 * maxLevel?}`): one option per spell, by level and name, its value the uuids of its Items, comma-joined. Not a spell its
 * creature has, save one given for a while, which can be picked again.
 */
export function withCompendiumSpells(raw, items = []) {
    if (!listed(raw).some(offersCompendiumSpells))
        return raw;
    const owned = new Set([...items].filter(item => !item.flags?.wildpath?.temporary).map(item => String(item._stats?.compendiumSource ?? "")));
    return { ...raw, configuration: listed(raw).map(choice => {
            if (!offersCompendiumSpells(choice))
                return choice;
            const { lists = null, school = null, level = null, minLevel = 0, maxLevel = 9 } = choice.optionsFrom;
            const [from, to] = [level ?? minLevel, level ?? maxLevel];
            const key = JSON.stringify([lists, school, from, to]);
            if (catalog && !worked.has(key)) {
                worked.set(key, spellChoiceOptions(catalog, { spellLists: lists, tagsAll: school ? [`school:${school}`] : [],
                    ...(to ? { minSpellLevel: from, maxSpellLevel: to } : { spellLevel: 0 }) }, new Set()));
            }
            return { ...choice, options: (worked.get(key) ?? []).filter(({ value }) => !value.split(",").some(uuid => owned.has(uuid)))
                    .map(({ value, label }) => ({ id: value, value, label })) };
        }) };
}
