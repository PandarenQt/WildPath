/**
 * What an object is made of and what a dead creature yields (docs/architecture/inventory.md, "Recipes and harvesting"):
 * - `system.recipe` on an object: `{components?: [{item, quantity}], check?: {ability?, skill?, tool?, dc}, days?, cost?, spoils?: true}`;
 * - `system.harvest` on gear a stat block carries: such a check, made to take it from the dead creature.
 * A component is any gear by its identifier, or by its name in any case.
 */
import {WILDPATH} from "../config.mjs";
import {TOOLS, toolKey} from "./level-up.mjs";
import {countedRollTotal} from "./rolls.mjs";
import {identifierOf, isPlainObject} from "./values.mjs";

const isCount = value => Number.isInteger(value) && (value >= 1);
const isText = value => (typeof value === "string") && Boolean(value.trim());
const strangeKey = (value, keys) => Object.keys(value).find(key => !keys.includes(key)) ?? null;

/** What is wrong with a check, null when nothing is. */
export function checkProblem(check) {
  if ( !isPlainObject(check) ) return "a check is an object";
  const {ability, skill, tool, dc} = check, strange = strangeKey(check, ["ability", "skill", "tool", "dc"]);
  if ( strange ) return `a check has no "${strange}"`;
  if ( !ability && !skill ) return "a check names an ability or a skill, a tool's too";
  if ( (ability !== undefined) && !Object.hasOwn(WILDPATH.ABILITIES, ability) ) return `no ability "${ability}"`;
  if ( (skill !== undefined) && !Object.hasOwn(WILDPATH.SKILLS, skill) ) return `no skill "${skill}"`;
  if ( (tool !== undefined) && !isText(tool) ) return "tool is a tool's name";
  return isCount(dc) ? null : "a check's dc is a whole number of at least 1";
}

/** What is wrong with a recipe, null when nothing is. */
export function recipeProblem(recipe) {
  if ( !isPlainObject(recipe) ) return "a recipe is an object";
  const {components, check, days, cost, spoils} = recipe, strange = strangeKey(recipe, ["components", "check", "days", "cost", "spoils"]);
  if ( strange ) return `a recipe has no "${strange}"`;
  if ( !Object.keys(recipe).length ) return "a recipe says something";
  if ( (components !== undefined) && !(Array.isArray(components) && components.length && components.every(part => isPlainObject(part)
    && !strangeKey(part, ["item", "quantity"]) && isText(part.item) && identifierOf({name: part.item}) && isCount(part.quantity))) ) return "components is a list of {item: its name or identifier, quantity: 1 or more}";
  if ( (days !== undefined) && !isCount(days) ) return "days is a whole number of at least 1";
  if ( (cost !== undefined) && !(Number.isFinite(cost) && (cost >= 0)) ) return "cost is a number of GP";
  if ( (spoils !== undefined) && ((spoils !== true) || !check) ) return "spoils is true, beside a check";
  return (check === undefined) ? null : checkProblem(check);
}

/** A check in words: "Nature", "Smith's Tools (Might)". */
export function checkText({ability=null, skill=null, tool=null}, localize=key => globalThis.game.i18n.localize(key)) {
  const key = toolKey(tool);
  const named = [skill ? localize(WILDPATH.SKILLS[skill].label) : null, tool ? (Object.hasOwn(TOOLS, key) ? localize(`WILDPATH.TOOLS.${key}`) : tool) : null].filter(Boolean).join(", ");
  const used = ability ? localize(WILDPATH.ABILITIES[ability].label) : "";
  return named ? (used ? `${named} (${used})` : named) : used;
}

/** What `actor` rolls for a check, judged at once; null when it isn't rolled. */
export async function rollCheck(actor, {ability=null, skill=null, tool=null}) {
  return countedRollTotal(await actor.rollTest?.({ability, skill, tool, judged: true}));
}

/** Components as typed, one a line: "2 Frost Gland"; no number is one. */
export const componentsFromText = text => String(text ?? "").split(/\r?\n/).map(line => /^\s*(?:(\d+)\s+)?(.*?)\s*$/.exec(line))
  .filter(([, , item]) => item).map(([, count, item]) => ({item, quantity: Math.max(Number(count ?? 1), 1)}));
export const componentsText = (components=[]) => components.map(({item, quantity}) => `${quantity} ${item}`).join("\n");

/** A check from the sheet's fields; null while neither a skill nor an ability is chosen. */
export function checkFromFields({ability, skill, tool, dc}={}) {
  return (ability || skill) ? {...(ability ? {ability} : {}), ...(skill ? {skill} : {}), ...(isText(tool) ? {tool: tool.trim()} : {}), dc: Math.max(Math.trunc(Number(dc)) || 10, 1)} : null;
}

/** A recipe from the sheet's fields; null when they say nothing. */
export function recipeFromFields({components, check, days, cost, spoils}={}) {
  const parts = componentsFromText(components), roll = checkFromFields(check), blank = value => (value == null) || (value === "");
  const recipe = {...(parts.length ? {components: parts} : {}), ...(roll ? {check: roll} : {}), ...(Number(days) >= 1 ? {days: Math.trunc(Number(days))} : {}),
    ...(blank(cost) ? {} : {cost: Math.max(Number(cost) || 0, 0)}), ...((roll && spoils) ? {spoils: true} : {})};
  return Object.keys(recipe).length ? recipe : null;
}

/**
 * What a recipe's components take from `actor`'s gear: `spent`, writes for writeInOrder (each `[item, {"system.quantity"}]`, down to
 * 0), and `lacking`, what it has too few of (`{item, quantity}`, how many more). Attuned gear is not taken.
 */
export function componentsFrom(actor, recipe) {
  const left = new Map([...actor.items].filter(item => (item.type === "gear") && (item.system.attunement !== "attuned"))
    .map(item => [item, Math.max(Number(item.system.quantity) || 0, 0)]));
  const spent = new Map(), lacking = [];
  for ( const {item: wanted, quantity} of recipe?.components ?? [] ) {
    const key = identifierOf({name: wanted});
    let missing = quantity;
    for ( const [item, has] of left ) {
      const names = [item.flags?.wildpath?.source?.identifier, identifierOf({name: item._source?.name ?? item.name})];
      const taken = names.includes(key) ? Math.min(has, missing) : 0;
      if ( !taken ) continue;
      left.set(item, has - taken);
      spent.set(item, has - taken);
      missing -= taken;
    }
    if ( missing ) lacking.push({item: wanted, quantity: missing});
  }
  return {lacking, spent: [...spent].map(([item, rest]) => [item, {"system.quantity": rest}])};
}

/** Takes gear that componentsFrom used up off its creature. */
export async function clearUsedUp(actor, spent) {
  const gone = spent.filter(([, data]) => data["system.quantity"] === 0).map(([item]) => item.id);
  if ( gone.length ) await actor.deleteEmbeddedDocuments("Item", gone);
}
