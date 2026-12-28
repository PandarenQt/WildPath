/**
 * A short, plain summary of what an ActionDefinition does, for the item sheet's Builder: each line names one part of
 * the definition as the engine reads it, in the words of the Builder's own fields.
 */
import {damageTypeLabel} from "./damage-type-label.mjs";
import {formatFormula} from "./formula.mjs";
import {TOOLS, toolKey} from "./level-up.mjs";
import {evaluateValueExpression} from "./value-expressions.mjs";

type Data = Record<string, unknown>;
type Localize = (key: string) => string;
interface Requirement {capability?: string; resource?: string; amount?: number}
interface Costs {allOf?: Requirement[]; anyOf?: Requirement[][]}
interface DiceLike {type?: string; number?: number; faces?: number; value?: number; terms?: DiceLike[]}

const gameLanguage = () => (globalThis as {game?: {i18n?: {lang?: string}}}).game?.i18n?.lang ?? "en";

const capitalized = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/** An id as the lang keys write it ("bonus-action": "BonusAction"). */
const keyOf = (id: string) => id.split(/[-_]/u).map(capitalized).join("");

function fill(localize: Localize, key: string, data: Record<string, unknown>): string {
  return localize(key).replace(/\{(\w+)\}/gu, (text, name: string) => (name in data ? String(data[name]) : text));
}

/** The word a lang group has for a key; `id`, the key itself unless given, where it has none, so nothing is left out. */
function wordFor(localize: Localize, group: string, name: string, id=name): string {
  const key = `WILDPATH.${group}.${name}`;
  const text = localize(key);
  return (text === key) ? id : text;
}

const slotLevel = (requirement: Requirement) => Number(/^spell-slot\.(\d+)$/u.exec(requirement.capability ?? requirement.resource ?? "")?.[1]) || 0;

function requirementText(requirement: Requirement, localize: Localize, pools: ReadonlyMap<string, string>): string {
  const id = requirement.capability ?? requirement.resource ?? "?";
  const amount = requirement.amount ?? 1;
  if ( id === "movement" ) return fill(localize, "WILDPATH.CAROUSEL.MovementLeft", {feet: amount});
  const level = slotLevel(requirement);
  const name = level ? fill(localize, "WILDPATH.SPELLCASTING.SlotCost", {level})
    : (id === "spell-slot.pact") ? localize("WILDPATH.SPELLCASTING.PactCost") : pools.get(id) || wordFor(localize, "RESOURCES", keyOf(id), id);
  return (amount === 1) ? name : `${name} ×${amount}`;
}

function costText(costs: Costs | undefined | null, localize: Localize, pools: ReadonlyMap<string, string>): string | null {
  const paid = (branch: Requirement[]) => (branch.length ? branch.map(entry => requirementText(entry, localize, pools)).join(" + ")
    : localize("WILDPATH.BUILDER.Costs.Free"));
  if ( !costs?.anyOf?.length ) return costs?.allOf?.length ? paid(costs.allOf) : null;
  // A slot of each level up to the ninth is one way to pay: the lowest, or a higher one.
  const levels = costs.anyOf.map(branch => ((branch.length === 1) && ((branch[0]!.amount ?? 1) === 1) ? slotLevel(branch[0]!) : 0));
  const lowest = Math.min(...levels.filter(Boolean));
  const upToNinth = (lowest < 9) && Array.from({length: 9 - lowest}, (_, index) => lowest + 1 + index).every(level => levels.includes(level));
  const ways = costs.anyOf.flatMap((branch, index) => {
    if ( !upToNinth || !levels[index] ) return [paid(branch)];
    return (levels[index] === lowest) ? [fill(localize, "WILDPATH.BUILDER.Summary.SlotOrHigher", {level: lowest})] : [];
  });
  return new Intl.ListFormat(gameLanguage(), {type: "disjunction"}).format(ways);
}

/** A formula's terms as a reader says them: "2d8 + spellcasting modifier". */
export function wordedFormula(formula: string, localize: Localize): string {
  return formula.replace(/\bspellmod\b/gu, () => localize("WILDPATH.PROMPT.Configure.Term.Spellcasting"))
    .replace(/\bprof\b/gu, () => localize("WILDPATH.PROMPT.Configure.Term.Proficiency"))
    .replace(/\blevel\b(?!\()/gu, () => localize("WILDPATH.PROMPT.Configure.Term.Level"))
    .replace(/\bmod\((\w+)\)/gu, (_, ability: string) => fill(localize, "WILDPATH.PROMPT.Configure.Term.Ability",
      {ability: wordFor(localize, "ABILITIES", capitalized(ability), ability)}))
    .replace(/\blevel\(([\w-]+)\)/gu, (_, name: string) => fill(localize, "WILDPATH.PROMPT.Configure.Term.ClassLevel", {class: capitalized(name)}));
}

/** The builder's formula in words, each row of a table by level included; one only Advanced can show is said to be there. */
function amountText(expression: DiceLike | undefined | null, localize: Localize): string {
  const text = formatFormula(expression);
  if ( text === null ) return localize("WILDPATH.BUILDER.Summary.AdvancedFormula");
  // Numbers alone are worked out: "8 - 8 + 15" is 15.
  if ( /\d [-+*/] /u.test(text) && !/[a-z]/iu.test(text) ) {
    const worked = evaluateValueExpression(expression as never);
    if ( worked.ok ) return String(worked.value);
  }
  const rows = text.replace(/table\((level(?:\([\w-]+\))?), ((?:\d+: [^(),:]+(?:, )?)+)\)/gu, (table, key: string, steps: string) => {
    const said = steps.split(", ").map(step => step.split(": ")).map(([level, value]) =>
      fill(localize, "WILDPATH.BUILDER.Summary.AtLevel", {value, level: `${key} ${level}`})).join(", ");
    return (table === text) ? said : `(${said})`;
  });
  return wordedFormula(rows, localize);
}

/** A formula's text with each table by level as its first row, for a reader who has no level to pick another. */
export const firstTableRows = (text: string) => text.replace(/table\([^:]*: ([^,)]*)[^)]*\)/gu, "$1");

/** How long using an Action takes (`longUse`), in the game's language ("10 minutes"); null when it takes no such time. */
export function longUseText(longUse: {value?: number; units?: string} | null | undefined): string | null {
  if ( !longUse?.value ) return null;
  return new Intl.NumberFormat(gameLanguage(), {style: "unit", unit: String(longUse.units).replace(/s$/, ""), unitDisplay: "long"}).format(longUse.value);
}

/**
 * One line per part of the definition, as [label, text] pairs; an absent part has no line. `localize` reads the lang keys,
 * `pools` names its creature's pools by id, and `creatureName` reads a creature's name from its UUID (null when it is not found).
 */
export function summarizeActionDefinition(definition: Data | null | undefined, localize: Localize = key => key,
  {pools=new Map(), creatureName=() => null}: {pools?: ReadonlyMap<string, string>; creatureName?: (uuid: string) => string | null}={}): Array<[string, string]> {
  if ( !definition ) return [];
  const d = definition as {longUse?: {value?: number; units?: string}; costs?: Costs; controllerCosts?: Costs;
    targeting?: {type?: string; count?: number | DiceLike}; range?: {type?: string; distance?: {value?: number}; normal?: {value?: number};
      long?: {value?: number}}; area?: {shape?: string; size?: {value?: number | DiceLike}; persistence?: unknown};
    attack?: {type?: string; defenseKey?: string; properties?: string[]; proficient?: boolean};
    save?: {ability?: string; dc?: {value?: number; valueExpression?: DiceLike}};
    check?: {ability?: string; skill?: string; tool?: string; dc?: {value?: number; valueExpression?: DiceLike}; contest?: unknown};
    damage?: Array<{expression?: DiceLike; damageType?: string}>; healing?: Array<{expression?: DiceLike}>;
    effects?: Array<{type?: string; conditionId?: string; name?: string}>; transform?: {formRef?: string; choiceId?: string; formFrom?: string; revert?: boolean};
    summon?: {actorRef?: string; choiceId?: string; copyTarget?: unknown; count?: number; concentration?: boolean};
    configuration?: Array<{id?: string; label?: string; cost?: Costs; dependsOn?: unknown; predicate?: unknown}>; stabilize?: boolean};
  const say = (key: string) => localize(`WILDPATH.BUILDER.Summary.${key}`);
  const word = (group: string, id: string) => wordFor(localize, group, id);
  const number = (value: number | DiceLike | undefined) => ((typeof value === "object") ? amountText(value, localize) : String(value ?? "?"));
  const feet = (value: unknown) => fill(localize, "WILDPATH.PROMPT.Configure.Range.feet", {feet: value});
  const dc = (entry: {value?: number; valueExpression?: DiceLike} | undefined) => number(entry?.value ?? entry?.valueExpression);
  const ability = (id: string) => wordFor(localize, "ABILITIES", capitalized(id), id);
  const named = (group: string, id: string) => wordFor(localize, group, keyOf(id), id);
  const creature = (uuid: string) => creatureName(uuid) ?? uuid;
  const cost = [costText(d.costs, localize, pools),
    // The slot a spell is cast with is one of its choices. One another choice opens is named there only.
    ...(d.configuration ?? []).filter(choice => !choice.dependsOn && !choice.predicate).map(choice => costText(choice.cost, localize, pools))]
    .filter(text => text !== null).join(" + ");
  const {targeting, range, area, attack, save, check, summon, transform} = d;
  const distance = (range?.distance ?? range?.normal)?.value;
  const lines: Array<[string, string | null]> = [
    ["WILDPATH.BUILDER.Section.costs", cost || localize("WILDPATH.BUILDER.Costs.Free")],
    ["WILDPATH.BUILDER.Summary.LongUse", longUseText(d.longUse)],
    ["WILDPATH.BUILDER.Summary.ControllerCost", costText(d.controllerCosts, localize, pools)],
    ["WILDPATH.BUILDER.Section.targets", targeting?.type ? word("BUILDER.Targets", targeting.type)
      + ((targeting.count && !((targeting.type === "single") && (targeting.count === 1))) ? ` (${number(targeting.count)})` : "") : null],
    ["WILDPATH.BUILDER.Section.range", range?.type ? word("BUILDER.Range", range.type)
      + ((distance == null) ? "" : ` ${feet(range.long?.value ? `${distance}/${range.long.value}` : distance)}`) : null],
    ["WILDPATH.BUILDER.Section.area", area?.shape
      ? fill(key => (localize(key) === key ? `${area.shape} {feet}` : localize(key)), `WILDPATH.PROMPT.Configure.Area.${area.shape}`,
        {feet: number(area.size?.value)}) + (area.persistence ? `, ${say("Lasting")}` : "") : null],
    ["WILDPATH.BUILDER.Summary.Attack", attack ? fill(localize, "WILDPATH.BUILDER.Summary.Against", {type: word("BUILDER.Roll", attack.type ?? "?"),
      defense: ((attack.defenseKey ?? "ac") === "ac") ? localize("WILDPATH.SHEET.ArmorClass") : ability(attack.defenseKey!)})
      + (attack.properties?.length ? ` (${attack.properties.map(property => named("BUILDER.Roll", property)).join(", ")})` : "")
      + (attack.proficient ? `, ${say("Proficient")}` : "") : null],
    ["WILDPATH.BUILDER.Summary.Save", save ? fill(localize, "WILDPATH.PROMPT.Configure.SaveDC", {ability: ability(save.ability ?? "?"), dc: dc(save.dc)}) : null],
    ["WILDPATH.BUILDER.Summary.Check", check ? [check.ability && ability(check.ability),
      ...[check.skill && named("SKILLS", check.skill), check.tool && (TOOLS[toolKey(check.tool)]?.name ?? check.tool)]
        .map(text => (text && check.ability ? `(${text})` : text)),
      check.contest ? say("Contest") : `${localize("WILDPATH.BUILDER.Roll.DC")} ${dc(check.dc)}`].filter(Boolean).join(" ") : null],
    ["WILDPATH.BUILDER.Section.damage", d.damage?.length ? d.damage.map(entry => `${amountText(entry.expression, localize)} ${entry.damageType
      ? damageTypeLabel(entry.damageType, {has: key => localize(key) !== key, localize}) : ""}`.trim()).join(", ") : null],
    ["WILDPATH.BUILDER.Section.healing", d.healing?.length ? d.healing.map(entry => amountText(entry.expression, localize)).join(", ") : null],
    ["WILDPATH.BUILDER.Section.effects", d.effects?.length ? d.effects.map(entry => entry.name
      ?? (entry.conditionId ? named("CONDITIONS", entry.conditionId) : (entry.type === "item") ? say("Item") : entry.type ?? "?")).join(", ") : null],
    ["WILDPATH.BUILDER.Summary.Choices", d.configuration?.length
      ? d.configuration.map(choice => (choice.label ? localize(choice.label) : choice.id ?? "?")).join(", ") : null],
    ["WILDPATH.BUILDER.Summary.Transform", transform ? (transform.revert ? say("Revert") : transform.formRef ? creature(transform.formRef)
      : say(transform.formFrom ? "TargetBody" : "Chosen")) : null],
    ["WILDPATH.BUILDER.Summary.Summon", summon ? `${summon.actorRef ? creature(summon.actorRef) : say((summon.copyTarget != null) ? "TargetCopy" : "Chosen")} ×${
      number(summon.count ?? 1)}${summon.concentration ? `, ${say("Concentration")}` : ""}` : null],
    ["WILDPATH.BUILDER.Summary.Stabilize", d.stabilize ? say("Dying") : null]
  ];
  return lines.filter((line): line is [string, string] => line[1] !== null).map(([label, text]) => [localize(label), text]);
}

/** What tells an Action a player may choose (a spell, a weapon to master) from the others, before what it does: its school and mastery property. */
export function optionFacts(definition: unknown, localize=(key: string) => key): string[] {
  const {tags, attack} = (definition ?? {}) as {tags?: string[]; attack?: {weapon?: {mastery?: string}}};
  const school = tags?.find(tag => tag.startsWith("school:"))?.slice("school:".length);
  const mastery = attack?.weapon?.mastery;
  return [...(school ? [localize(`WILDPATH.BUILDER.School.${school}`)] : []),
    ...(mastery ? [`${localize("WILDPATH.BUILDER.Roll.Mastery")}: ${localize(`WILDPATH.MASTERY.${mastery}`)}`] : [])];
}
