/**
 * A short, plain summary of what an ActionDefinition does, for the item sheet's Builder: each line names one part of
 * the definition as the engine reads it, in the words of the Builder's own fields.
 */
import { CAST_LEVEL } from "./action-builder.mjs";
import { pickLabel } from "./combat-statistics.mjs";
import { damageTypeLabel } from "./damage-type-label.mjs";
import { formatFormula } from "./formula.mjs";
import { TOOLS, toolKey } from "./level-up.mjs";
import { evaluateValueExpression } from "./value-expressions.mjs";
const gameLanguage = () => globalThis.game?.i18n?.lang ?? "en";
const capitalized = (word) => word.charAt(0).toUpperCase() + word.slice(1);
/** An id as the lang keys write it ("bonus-action": "BonusAction"). */
const keyOf = (id) => id.split(/[-_]/u).map(capitalized).join("");
function fill(localize, key, data) {
    return localize(key).replace(/\{(\w+)\}/gu, (text, name) => (name in data ? String(data[name]) : text));
}
/** The word a lang group has for a key; `id`, the key itself unless given, where it has none, so nothing is left out. */
function wordFor(localize, group, name, id = name) {
    const key = `WILDPATH.${group}.${name}`;
    const text = localize(key);
    return (text === key) ? id : text;
}
const slotLevel = (requirement) => Number(/^spell-slot\.(\d+)$/u.exec(requirement.capability ?? requirement.resource ?? "")?.[1]) || 0;
function requirementText(requirement, localize, pools) {
    const id = requirement.capability ?? requirement.resource ?? "?";
    const amount = requirement.amount ?? 1;
    if (id === "movement")
        return fill(localize, "WILDPATH.CAROUSEL.MovementLeft", { feet: amount });
    const level = slotLevel(requirement);
    const name = level ? fill(localize, "WILDPATH.SPELLCASTING.SlotCost", { level })
        : (id === "spell-slot.pact") ? localize("WILDPATH.SPELLCASTING.PactCost") : pools.get(id) || wordFor(localize, "RESOURCES", keyOf(id), id);
    return (amount === 1) ? name : `${name} ×${amount}`;
}
/** Each way to pay, in words; none where nothing is asked. */
function costWays(costs, localize, pools) {
    const paid = (branch) => (branch.length ? branch.map(entry => requirementText(entry, localize, pools)).join(" + ")
        : localize("WILDPATH.BUILDER.Costs.Free"));
    if (!costs?.anyOf?.length)
        return costs?.allOf?.length ? [paid(costs.allOf)] : [];
    // A slot of each level up to the ninth is one way to pay: the lowest, or a higher one.
    const levels = costs.anyOf.map(branch => ((branch.length === 1) && ((branch[0].amount ?? 1) === 1) ? slotLevel(branch[0]) : 0));
    const lowest = Math.min(...levels.filter(Boolean));
    const upToNinth = (lowest < 9) && Array.from({ length: 9 - lowest }, (_, index) => lowest + 1 + index).every(level => levels.includes(level));
    return costs.anyOf.flatMap((branch, index) => {
        if (!upToNinth || !levels[index])
            return [paid(branch)];
        return (levels[index] === lowest) ? [fill(localize, "WILDPATH.BUILDER.Summary.SlotOrHigher", { level: lowest })] : [];
    });
}
const oneOf = (ways) => new Intl.ListFormat(gameLanguage(), { type: "disjunction" }).format(ways);
/** A formula's terms as a reader says them: "2d8 + spellcasting modifier". `pools` names a creature's pools by id. */
export function wordedFormula(formula, localize, pools = new Map()) {
    const term = (key, data = {}) => fill(localize, `WILDPATH.PROMPT.Configure.Term.${key}`, data);
    return formula.replace(/\b(mod|score|level|resource|resourcemax|enemies|allies|creatures)\(([^()]+)\)|\b(spellmod|castlevel|prof|level|party)\b/gu, (_, call, id, word) => {
        if (!call)
            return term({ spellmod: "Spellcasting", castlevel: "CastLevel", prof: "Proficiency", party: "Party" }[word] ?? "Level");
        if (call === "level")
            return term("ClassLevel", { class: capitalized(id) });
        if (["enemies", "allies", "creatures"].includes(call))
            return term(`Near.${call}`, { feet: id });
        if (call.startsWith("resource"))
            return term((call === "resource") ? "PoolLeft" : "PoolMaximum", { pool: pools.get(id) || id });
        return term((call === "mod") ? "Ability" : "Score", { ability: wordFor(localize, "ABILITIES", capitalized(id), id) });
    });
}
/** The builder's formula in words, each row of a table by level included; one only Advanced can show is said to be there. */
function amountText(expression, localize, pools) {
    const text = formatFormula(expression, { variables: CAST_LEVEL });
    if (text === null)
        return localize("WILDPATH.BUILDER.Summary.AdvancedFormula");
    // Numbers alone are worked out: "8 - 8 + 15" is 15.
    if (/\d [-+*/] /u.test(text) && !/[a-z]/iu.test(text)) {
        const worked = evaluateValueExpression(expression);
        if (worked.ok)
            return String(worked.value);
    }
    const rowsSaid = (formula) => formula.replace(/table\(([^(),:]+), ((?:(?:[\d.]+|else): (?:[^(),:]|\([^()]*\))+(?:, )?)+)\)/gu, (table, key, rows) => {
        const said = Array.from(rows.matchAll(/([\d.]+|else): ((?:[^(),:]|\([^()]*\))+)/gu), ([, at, value]) => ((at === "else")
            ? fill(localize, "WILDPATH.BUILDER.Summary.Otherwise", { value })
            : fill(localize, "WILDPATH.BUILDER.Summary.AtLevel", { value, level: `${key} ${at}` }))).join(", ");
        return (table === formula) ? said : `(${said})`;
    });
    // Twice: a table's row may be a table. A number of dice has parentheses of its own.
    return rowsSaid(rowsSaid(wordedFormula(text, localize, pools))).replace(/\(\(([^()]*)\)\)/gu, "($1)");
}
/** A formula's text with each table by level as its first row, for a reader who has no level to pick another. */
export const firstTableRows = (text) => text.replace(/table\([^:]*: ([^,)]*)[^)]*\)/gu, "$1");
/** How long using an Action takes (`longUse`), in the game's language ("10 minutes"); null when it takes no such time. */
export function longUseText(longUse) {
    if (!longUse?.value)
        return null;
    return new Intl.NumberFormat(gameLanguage(), { style: "unit", unit: String(longUse.units).replace(/s$/, ""), unitDisplay: "long" }).format(longUse.value);
}
/**
 * One line per part of the definition, as [label, text] pairs; an absent part has no line. `localize` reads the lang keys,
 * `pools` names its creature's pools by id, and `creatureName` reads a creature's name from its UUID (null when it is not found).
 */
export function summarizeActionDefinition(definition, localize = key => key, { pools = new Map(), creatureName = () => null } = {}) {
    if (!definition)
        return [];
    const d = definition;
    const say = (key) => localize(`WILDPATH.BUILDER.Summary.${key}`);
    const word = (group, id) => wordFor(localize, group, id);
    const number = (value) => ((typeof value === "object") ? amountText(value, localize, pools) : String(value ?? "?"));
    const feet = (value) => fill(localize, "WILDPATH.PROMPT.Configure.Range.feet", { feet: value });
    const dc = (entry) => number(entry?.value ?? entry?.valueExpression);
    const ability = (id) => wordFor(localize, "ABILITIES", capitalized(id), id);
    const named = (group, id) => wordFor(localize, group, keyOf(id), id);
    const creature = (uuid) => creatureName(uuid) ?? uuid;
    const choices = (d.configuration ?? []).map(choice => ({ name: choice.label ? localize(choice.label) : choice.id ?? "?",
        ways: costWays(choice.cost, localize, pools), opened: Boolean(choice.predicate) || ([choice.dependsOn ?? choice.dependencies ?? []].flat().length > 0) }));
    // The slot a spell is cast with is one of its choices. What a choice costs that only another's answer opens is said beside its name.
    const costs = [costWays(d.costs, localize, pools), ...choices.filter(choice => !choice.opened).map(choice => choice.ways)].filter(ways => ways.length);
    const cost = costs.map(ways => (((costs.length > 1) && (ways.length > 1)) ? `(${oneOf(ways)})` : oneOf(ways))).join(" + ");
    const { targeting, range, area, attack, save, check, summon, transform, teleport } = d;
    const distance = (range?.distance ?? range?.normal)?.value;
    const lines = [
        ["WILDPATH.BUILDER.Section.costs", cost || localize("WILDPATH.BUILDER.Costs.Free")],
        ["WILDPATH.BUILDER.Summary.LongUse", longUseText(d.longUse)],
        ["WILDPATH.BUILDER.Summary.ControllerCost", oneOf(costWays(d.controllerCosts, localize, pools)) || null],
        ["WILDPATH.BUILDER.Section.targets", targeting?.type ? word("BUILDER.Targets", targeting.type)
                + ((targeting.count && !((targeting.type === "single") && (targeting.count === 1))) ? ` (${number(targeting.count)})` : "") : null],
        ["WILDPATH.BUILDER.Section.range", range?.type ? word("BUILDER.Range", range.type)
                + ((distance == null) ? "" : ` ${feet(range.long?.value ? `${distance}/${range.long.value}` : distance)}`) : null],
        ["WILDPATH.BUILDER.Section.area", area?.shape
                ? fill(key => (localize(key) === key ? `${area.shape} {feet}` : localize(key)), `WILDPATH.PROMPT.Configure.Area.${area.shape}`, { feet: number(area.size?.value) }) + (area.persistence ? `, ${say("Lasting")}` : "") : null],
        ["WILDPATH.BUILDER.Summary.Attack", attack ? fill(localize, "WILDPATH.BUILDER.Summary.Against", { type: word("BUILDER.Roll", attack.type ?? "?"),
                defense: ((attack.defenseKey ?? "ac") === "ac") ? localize("WILDPATH.SHEET.ArmorClass") : ability(attack.defenseKey) })
                + (attack.properties?.length ? ` (${attack.properties.map(property => named("BUILDER.Roll", property)).join(", ")})` : "")
                + (attack.proficient ? `, ${say("Proficient")}` : "") : null],
        [save?.check ? "WILDPATH.BUILDER.Summary.TargetCheck" : "WILDPATH.BUILDER.Summary.Save", save ? fill(localize, "WILDPATH.PROMPT.Configure.SaveDC", { ability: save.check ? save.check.map(pick => localize(pickLabel(pick) ?? pick)).join(" / ") : ability(save.ability ?? "?"), dc: dc(save.dc) }) : null],
        ["WILDPATH.BUILDER.Summary.Check", check ? [check.ability && ability(check.ability),
                ...[check.skill && named("SKILLS", check.skill), check.tool && (TOOLS[toolKey(check.tool)]?.name ?? check.tool)]
                    .map(text => (text && check.ability ? `(${text})` : text)),
                check.contest ? say("Contest") : check.dc?.against ? say(check.dc.against === "ac" ? "TargetAc" : "TargetPassive") : `${localize("WILDPATH.BUILDER.Roll.DC")} ${dc(check.dc)}`].filter(Boolean).join(" ") : null],
        ["WILDPATH.BUILDER.Section.damage", d.damage?.length ? d.damage.map(entry => `${amountText(entry.expression, localize, pools)} ${entry.damageType
                ? damageTypeLabel(entry.damageType, { has: key => localize(key) !== key, localize }) : ""}`.trim()).join(", ") : null],
        ["WILDPATH.BUILDER.Section.healing", d.healing?.length ? d.healing.map(entry => amountText(entry.expression, localize, pools)).join(", ") : null],
        ["WILDPATH.BUILDER.Section.effects", d.effects?.length ? d.effects.map(entry => entry.name
                ?? (entry.conditionId ? named("CONDITIONS", entry.conditionId) : (entry.type === "item") ? say((entry.item === "held") ? "HeldItem" : "Item") : entry.type ?? "?")).join(", ") : null],
        ["WILDPATH.BUILDER.Summary.Choices", choices.map(({ name, ways, opened }) => ((opened && ways.length) ? `${name} (${oneOf(ways)})` : name)).join(", ") || null],
        ["WILDPATH.BUILDER.Summary.Transform", transform ? (transform.revert ? say("Revert") : transform.formRef ? creature(transform.formRef)
                : say(transform.formFrom ? "TargetBody" : "Chosen")) : null],
        ["WILDPATH.BUILDER.Summary.Teleport", teleport ? [teleport.to ? (teleport.to.marks ?? []).join(" / ") : feet(teleport.distance),
                teleport.to?.random && say("TeleportRandom"), (teleport.who === "targets") ? say("TeleportTargets") : teleport.withTargets && say("TeleportWithTargets")]
                .filter(Boolean).join(", ") : null],
        ["WILDPATH.BUILDER.Summary.Summon", summon ? `${summon.actorRef ? creature(summon.actorRef) : say((summon.copyTarget != null) ? "TargetCopy" : "Chosen")} ×${[...new Set((summon.counts ?? [summon]).map(({ count }) => number(count ?? 1)))].join(" / ")}${summon.concentration ? `, ${say("Concentration")}` : ""}` : null],
        ["WILDPATH.BUILDER.Summary.Stabilize", d.stabilize ? say("Dying") : null]
    ];
    return lines.filter((line) => line[1] !== null).map(([label, text]) => [localize(label), text]);
}
/** What tells an Action a player may choose (a spell, a weapon to master) from the others, before what it does: its school and mastery property. */
export function optionFacts(definition, localize = (key) => key) {
    const { tags, attack } = (definition ?? {});
    const school = tags?.find(tag => tag.startsWith("school:"))?.slice("school:".length);
    const mastery = attack?.weapon?.mastery;
    return [...(school ? [localize(`WILDPATH.BUILDER.School.${school}`)] : []),
        ...(mastery ? [`${localize("WILDPATH.BUILDER.Roll.Mastery")}: ${localize(`WILDPATH.MASTERY.${mastery}`)}`] : [])];
}
