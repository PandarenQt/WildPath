import {evaluatePredicate, PREDICATE_CODES} from "../../module/helpers/predicates.mjs";
import {actsFromIssues} from "../../module/helpers/acting-origin.mjs";
import {CHOICE_EFFECTS} from "./authored-lints.mjs";

/**
 * The Item flags (`flags.wildpath.<key>`) an authored entry may write (authored.mjs, `flags`): rules the engine reads there and
 * nowhere else. Each says what is wrong with a value, as the engine itself takes any and ignores what it does not know. Where
 * their readers are: docs/architecture/classes-and-spellcasting.md ("Cast options", "A roll's mode cancelled before its d20",
 * "A feature's free cast") and rule-elements.md ("Weapon damage rolled twice").
 */

const isObject = value => Boolean(value) && (typeof value === "object") && !Array.isArray(value);
const isText = value => (typeof value === "string") && Boolean(value.trim());
const isTexts = value => Array.isArray(value) && (value.length > 0) && value.every(isText);
const isCount = value => Number.isInteger(value) && (value > 0);
const isAmount = value => isCount(value) || (isObject(value) && isText(value.type));
const isTrue = value => value === true;
const isPredicate = value => isObject(value) && (evaluatePredicate(value, {}).code !== PREDICATE_CODES.INVALID);
const oneOf = (...values) => value => values.includes(value);
const either = (...tests) => value => tests.some(test => test(value));
const listOf = (...values) => value => (value.length > 0) && value.every(entry => values.includes(entry));

/** What is wrong with an object's keys, `shape` a test for each it may have; `needs` those it must have. */
function shapeIssues(value, shape, needs=[]) {
  if ( !isObject(value) ) return ["it is an object"];
  return [...Object.keys(value).filter(key => !Object.hasOwn(shape, key)).map(key => `unknown key "${key}" (it reads ${Object.keys(shape).join(", ")})`),
    ...Object.entries(shape).filter(([key, test]) => (key in value) && !test(value[key])).map(([key]) => `${key} has a wrong value`),
    ...needs.filter(key => !(key in value)).map(key => `it needs ${key}`)];
}

const MODES = ["advantage", "disadvantage"];
const ROLL_MODE_OFFER = {tests: value => Array.isArray(value) && listOf("attack", "check", "save")(value), range: isCount, pool: isText, amount: isCount, reaction: oneOf(true, "others"),
  side: oneOf("self", "both", "foes"), whileStatus: either(isText, value => isObject(value) && !shapeIssues(value, {allies: isText, foes: isText}).length), unlessStatus: either(isText, isTexts),
  add: either(oneOf(...MODES), value => Array.isArray(value) && listOf(...MODES)(value)), others: isTrue, targeted: isTrue};

const CAST_OPTION = {choice: either(isText, value => isObject(value) && !shapeIssues(value, {id: isText, label: isText, none: isText}, ["id"]).length), value: isText, order: Number.isFinite, name: isText,
  label: isText, labelFrom: isText, anyAction: isTrue, cost: value => isObject(value) && !shapeIssues(value, {capability: isText, amount: isAmount}, ["capability"]).length, when: isPredicate, slot: isTrue,
  effects: value => Array.isArray(value) && value.every(isObject), unprepared: isTrue, always: isTrue, again: isText, free: isText};
/** The kinds that are no option of a choice of their own, so nobody reads their name. */
const UNNAMED = ["slot", "unprepared", "always", "again", "free"];

function castOptionIssues(value) {
  const issues = shapeIssues(value, CAST_OPTION);
  if ( issues.length ) return issues;
  const effects = value.effects ?? [];
  for ( const {type} of effects ) if ( ![...CHOICE_EFFECTS, "scale-range"].includes(type) ) issues.push(`no effect "${type}"`);
  for ( const {type, actsFrom} of effects ) if ( type === "act-from" ) issues.push(...actsFromIssues(actsFrom).map(issue => issue.reason));
  // `<label>One` and `<label>Free` are read too, so words of its own would be shown with those endings.
  if ( value.label && !/^[A-Z]+\.\S+$/.test(value.label) ) issues.push("label is a language key: write what it is called in name");
  if ( !value.name && !value.label && !UNNAMED.some(key => value[key]) ) issues.push("it needs name");
  if ( value.slot && !value.cost && effects.length ) issues.push("a slot option with effects needs a cost: without one it is never offered");
  if ( value.always && (!effects.length || effects.some(effect => (effect.type !== "set-save") && !((effect.type === "set-duration") && (effect.concentration === false)))) ) issues.push("an always option has set-save effects, or a set-duration with concentration false, and no others");
  return issues;
}

const FLAGS = {
  castOption: castOptionIssues,
  rollModeOffer: value => (Array.isArray(value) ? (value.length ? value : [null]) : [value]).flatMap(offer => shapeIssues(offer, ROLL_MODE_OFFER, ["tests"])),
  freeCast: value => { const issues = shapeIssues(value, {spells: value => Array.isArray(value) && value.every(isText), granted: isTrue, fromFeatures: isTexts, resourceId: isText}, ["resourceId"]);
    return (issues.length || value.spells?.length || value.granted || value.fromFeatures) ? issues : ["it needs spells, granted or fromFeatures"]; },
  slotRecall: value => shapeIssues(value, {dice: dice => isObject(dice) && (dice.type === "dice") && isCount(dice.number) && isCount(dice.faces), maxLevel: level => isCount(level) && (level <= 9)}, ["dice"]),
  damageTwice: value => (isTrue(value) ? [] : shapeIssues(value, {tagsAll: isTexts, once: oneOf("turn", null)})),
  trained: value => (isTrue(value) ? [] : ["it is true"])
};
export const FLAG_KEYS = Object.keys(FLAGS);
/** Those read from gear alone: no Action of it is armor. */
const GEAR_FLAGS = ["trained"];

/** What is wrong with `flags`, an entry's (`gear`) or one Action's; null takes away what the conversion wrote. */
export function flagIssues(flags, {gear=false}={}) {
  if ( !isObject(flags) ) return ["an object by flag"];
  return Object.entries(flags).flatMap(([key, value]) => (!Object.hasOwn(FLAGS, key) ? [`no flag "${key}" (${FLAG_KEYS.join(", ")})`]
    : (!gear && GEAR_FLAGS.includes(key)) ? [`${key} is the entry's own, not an Action's`]
      : (value === null) ? [] : FLAGS[key](value).map(issue => `${key}: ${issue}`)));
}

/** The flags of these an Item has. */
export const flagsOf = item => Object.fromEntries(FLAG_KEYS.filter(key => item?.flags?.wildpath?.[key] != null).map(key => [key, item.flags.wildpath[key]]));

/** `flags` written on an Item, null ones taken away. */
export function writeFlags(item, flags) {
  item.flags.wildpath = Object.fromEntries(Object.entries({...item.flags.wildpath, ...structuredClone(flags)}).filter(([key, value]) => (value !== null) || !FLAG_KEYS.includes(key)));
}
