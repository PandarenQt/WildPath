import {ABILITY_MAP, CONDITION_MAP, CREATURE_TYPES, DAMAGE_TYPES, DND_SKILLS, creatureTypeOf, formulaExpression, nextTurnDuration, slugify,
  targetingOf} from "../dnd5e-to-wildpath.mjs";
import {chargesSpent, costOf, count, limitOf, reach, USE, USED_BY_OTHERS, words} from "../saddlebag-to-dnd5e.mjs";

/**
 * What the item-text readers share: regex sources for the things rules sentences name (`W`), and what each phrase is in
 * WildPath's terms. A phrase reader gives null for what it can't read whole; it never guesses.
 */

const ABILITIES = {strength: "str", dexterity: "dex", constitution: "con", intelligence: "int", wisdom: "wis", charisma: "cha"};
const CONDITIONS = Object.keys(CONDITION_MAP).filter(id => !/^cover|^poison$/.test(id)).sort((a, b) => b.length - a.length);
const list = item => `(?:${item})(?:(?:, (?:and |or )?| and | or )(?:${item}))*`;

/** Regex sources (no groups of their own), to build a reader's pattern from: `new RegExp(`^...(${W.DICE}) (${W.DAMAGE}) damage$`, "i")`. */
export const W = Object.freeze({
  NUMBER: String.raw`(?:\d+|an?|one|two|three|four|five|six)`,
  DICE: String.raw`\d+d\d+(?: ?[+−-] ?\d+)?`,
  DAMAGE: `(?:${DAMAGE_TYPES.join("|")})`,
  DAMAGES: list(DAMAGE_TYPES.join("|")),
  ABILITY: `(?:${Object.keys(ABILITIES).join("|")})`,
  SKILL: `(?:${Object.values(DND_SKILLS).join("|")})`,
  CONDITION: `(?:${CONDITIONS.join("|")})`,
  CONDITIONS: list(CONDITIONS.join("|")),
  CREATURE: `(?:${CREATURE_TYPES.map(type => (type.endsWith("y") ? `${type}|${type.slice(0, -1)}ies` : `${type}s?`)).join("|")})`,
  DURATION: String.raw`(?:for (?:up to )?(?:\d+|one) (?:round|minute|hour|day)s?|until the (?:start|end|beginning) of (?:your|its|the (?:target|creature)'s|that (?:target|creature)'s) next turn)`,
  // The item itself, in a word of its own or up to three ("this ring", "the magic sword"). Never "in this form".
  THING: String.raw`(?:this|the|it|these|them|your)(?: (?!\b(?:in|that|as|and|or|to|for|with|while)\b)[\w'-]+){0,3}?`
});

const KINDS = new Set(("item weapon armor shield sword longsword shortsword greatsword rapier scimitar blade dagger axe battleaxe greataxe handaxe hammer warhammer maul mace club flail morningstar whip staff quarterstaff "
  + "spear pike glaive halberd lance trident bident scythe sickle bow longbow shortbow crossbow sling pistol musket rod wand orb ring necklace amulet pendant medallion talisman charm brooch pin bracelet bracer armband gauntlet glove "
  + "belt sash boot shoe slipper greave cloak cape mantle robe garment shirt vest apron helm helmet hat cap hood crown circlet headband mask goggle glasse earring cuff bag backpack book tome instrument lantern lamp pauldron brace").split(" "));
/** Words of make and look: never a state the item is only sometimes in. */
const MADE_OF = /^(?:magic(?:al)?|black|white|gold(?:en)?|silver|platinum|brass|bronze|iron|steel|metal|wooden|leather|ear)$/i;
const singular = word => word.toLowerCase().replace(/'s?$/, "").replace(/s$/, "");
const NAMED_LAST = new RegExp(`\\b(${W.THING})\\W*$`, "i");
/**
 * Whether the thing a wearing phrase ends in ("while holding the magic sword") is the item called `name` as it always is: a
 * pronoun, its kind, its make or words of its name. Any other word may be a state, a part or a second thing ("the lit torch").
 */
export function isItself(phrase, name) {
  const [own, ...more] = NAMED_LAST.exec(phrase)?.[1].split(" ") ?? [];
  const named = new Set(String(name ?? "").split(/[^\p{L}']+/u).filter(Boolean).map(singular));
  return Boolean(own) && more.every(word => named.has(singular(word)) || (!/^your$/i.test(own) && (MADE_OF.test(word) || KINDS.has(singular(word)))));
}

/** Plain words of an item's HTML: straight quotes, one space between words. */
export const plain = html => words(String(html ?? "").replace(/<br[^>]*>|<\/h\d>/g, " ").replaceAll("&nbsp;", " ").replace(/[“”]/g, "\""));

/** Text as its sentences. */
export const sentencesOf = text => text.split(/(?<=[.!?]["')]?)\s+(?=["(]?[A-Z])/);
/**
 * A text's first sentence without its full stop, and the `rest` of it (null when there is none), for a reader to match the
 * one whole and name the other. `also`: a second sentence that belongs to the first ("On a failed save, ...").
 */
export function firstOf(text, also=null) {
  const sentences = sentencesOf(text), size = (also && sentences[1] && also.test(sentences[1])) ? 2 : 1;
  return {first: sentences.slice(0, size).join(" ").replace(/\.$/, ""), rest: sentences.slice(size).join(" ") || null};
}

/** An ability's name as WildPath's key: "Dexterity" is agility. */
export const abilityOf = name => ABILITY_MAP[ABILITIES[String(name).toLowerCase()]] ?? null;
/** A skill's key: "Sleight of Hand" is sleight-of-hand. */
export const skillOf = name => { const key = slugify(name); return Object.values(DND_SKILLS).some(skill => slugify(skill) === key) ? key : null; };
const every = (text, one) => { const found = String(text).toLowerCase().split(/, (?:and |or )?| and | or /).map(entry => one(entry.trim())); return found.length && found.every(Boolean) ? found : null; };
/** "cold, fire, or lightning" as damage types, null when one is none. */
export const damageTypesOf = text => every(text, name => (DAMAGE_TYPES.includes(name) ? name : null));
/** "charmed or frightened" as condition ids, null when one is none. */
export const conditionsOf = text => every(text, name => CONDITION_MAP[name] ?? null);
/** "a fiend or undead" as creature types, null when one is none. */
export const creatureTypesOf = text => every(text, name => creatureTypeOf(name.replace(/^(?:an?|any|the) /, "")));
/** "2d6 + 3" as a ValueExpression. */
export const diceOf = text => formulaExpression(String(text).replaceAll("−", "-").replace(/\s/g, ""));
export const numberOf = count;

/**
 * W.DURATION as an effect's duration: "for up to 10 minutes", "until the end of your next turn" (the item's user's: a
 * `source...` expiry), "until the start of its next turn" (its creature's own). Null for any other.
 */
export function durationOf(text) {
  const until = nextTurnDuration(String(text).replace(/\bbeginning of\b/i, "start of"));
  if ( until ) return until;
  const found = /^for (?:up to )?(\d+|one) (round|minute|hour|day)s?$/i.exec(String(text).trim());
  return found ? {value: count(found[1]), units: `${found[2].toLowerCase()}s`} : null;
}

/** "DC 15 Wisdom saving throw" anywhere in a text, as `{save, text}` (`save` an Action's); null when it asks none or a choice of two. */
export function saveOf(text) {
  const found = new RegExp(String.raw`\bDC (\d+) (${W.ABILITY})(?: (or) ${W.ABILITY})? sav(?:ing throw|e)\b`, "i").exec(text);
  return (found && !found[3]) ? {save: {ability: abilityOf(found[2]), dc: {value: Number(found[1])}}, text: found[0]} : null;
}

/** An Action's damage component. `on`: with a save, what a success leaves ("half" or "none"). */
export const damagePart = (dice, type, {id="damage-1", on=null}={}) => ({id, expression: diceOf(dice), damageType: type.toLowerCase(), provenance: "additional",
  ...(on ? {saveOutcomePolicy: {success: on, failure: "full"}} : {})});

/**
 * Where a use's words reach, in an Action's keys: `{range?, targeting, area?}`, or null when they give neither an area nor a
 * distance. An area is every creature in it, unless "of your choice".
 */
export function areaOf(text) {
  const notes = [], {target, range} = reach(text);
  if ( !target.template.type && !Number(range.value) && (range.units !== "touch") ) return null;
  const {targeting, area} = targetingOf({activity: {target, range}, system: {description: {value: text}}, notes});
  if ( notes.length ) return null;
  const distance = Number(range.value);
  return {...(distance ? {range: {type: "ranged", normal: {value: distance, unit: "ft"}}} : (range.units === "touch") ? {range: {type: "reach", distance: {value: 5, unit: "ft"}}}
    : (range.units === "self") ? {range: {type: "self"}} : {}), targeting, ...(area ? {area} : {})};
}

/** What a use costs of the turn, where its words say it: `{cost: "action"|"bonus-action"|"reaction", index, text}`, or null (another creature's too). */
export function activationOf(text) {
  const use = USE.exec(text);
  if ( !use || USED_BY_OTHERS.test(text.slice(0, use.index + use[0].length)) || /\buntil you use\b|\bif you (?:use|take)\b/i.test(text.slice(0, use.index + 4)) ) return null;
  const cost = costOf(use);
  return {cost: (cost === "bonus") ? "bonus-action" : cost, index: use.index, text: use[0]};
}

/** The charges a use's words spend: `{value, max?, more?}`, or null. */
export const chargesOf = chargesSpent;
/** How often its words let it be used: `{max, recovery}` in dnd5e's shape, or null. */
export const useLimitOf = limitOf;
