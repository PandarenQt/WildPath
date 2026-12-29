import {movementTracked} from "./combat.mjs";
import {ruleIssues} from "./rule-builder.mjs";
import {spellChoiceProblem} from "./spellcasting.mjs";
import {noticeText} from "./gm-notice.mjs";
import {unremovable} from "./effect-sources.mjs";

/** One problem in words: "Rule 2: …" (a list that is no list has no rule number). */
function describe({index, text: english, key}, i18n) {
  const text = (key && i18n?.localize?.(key)) || english;
  return (index < 0) ? text : (i18n?.format?.("WILDPATH.RULES.Issue", {n: index + 1, text}) ?? `${index + 1}: ${text}`);
}

/**
 * A RuleElement list's problems in words, one per rule, for the sheets and the GM. `ruleIssues` finds them: the shape,
 * an unknown type, and a rule that needs no context but cannot be worked out.
 * @param {unknown} ruleElements
 * @param {{format?(key: string, data: object): string}} [i18n]
 * @returns {string[]}
 */
export function ruleProblems(ruleElements, i18n=globalThis.game?.i18n) {
  return ruleIssues(ruleElements).map(issue => describe(issue, i18n));
}

/**
 * Whether an edit storing `next` as `document`'s RuleElements must be refused: it adds problems the stored list lacks
 * (a list already broken can still be edited). The GM or author is told which. A document being created is not
 * checked here: an import with a broken rule still arrives, and its creature's sheet flags it.
 * @param {{name?: string, toObject(source?: boolean): {system?: {ruleElements?: unknown}}}} document
 * @param {unknown} next
 * @param {{game?: any, ui?: any}} [options]
 * @returns {boolean}
 */
export function refuseBrokenRules(document, next, {game=globalThis.game, ui=globalThis.ui}={}) {
  if ( next === undefined ) return false;
  const before = new Set(ruleIssues(document.toObject(true).system?.ruleElements ?? []).map(issue => issue.text));
  const added = ruleIssues(next).filter(issue => !before.has(issue.text));
  if ( !added.length ) return false;
  const problems = added.map(issue => describe(issue, game?.i18n)).join(" ");
  ui?.notifications?.warn?.(noticeText(game?.i18n?.format?.("WILDPATH.RULES.Refused", {name: document.name ?? "", problems}) ?? problems));
  return true;
}

/**
 * Whether an edit storing `next` as `document`'s spell choice (`flags.wildpath.spellChoice`) must be refused: the choice
 * it leaves (`next` over the stored one: a partial edit writes some of its fields) cannot be read. The GM or author is
 * told why. Clearing it (`null`) passes. Like RuleElements, a document being created is not checked: its sheet names it.
 * @param {{name?: string, flags?: {wildpath?: {spellChoice?: unknown}}}} document
 * @param {unknown} next
 * @param {{game?: any, ui?: any}} [options]
 * @returns {boolean}
 */
export function refuseBrokenSpellChoice(document, next, {game=globalThis.game, ui=globalThis.ui}={}) {
  if ( (next === undefined) || (next === null) ) return false;
  const stored = document.flags?.wildpath?.spellChoice;
  const spellChoice = (next && (typeof next === "object") && !Array.isArray(next) && stored && (typeof stored === "object"))
    ? {...stored, ...next} : next;
  const problem = spellChoiceProblem({name: document.name, flags: {wildpath: {spellChoice}}});
  if ( !problem ) return false;
  ui?.notifications?.warn?.(noticeText(game?.i18n?.format?.("WILDPATH.RULES.Refused", {name: document.name ?? "", problems: problem}) ?? problem));
  return true;
}

/**
 * The fields that say what a document does: an Action's definition, its RuleElements, what each level gives, and a magic
 * item's rarity, which picks the tier its granted Actions offer (Q44, Q108 (c)'s default).
 */
const MECHANICS = Object.freeze(["system.definition", "system.ruleElements", "system.advancement", "system.rarity"]);

/** What gear is worth and how it is worn, and what a Bastion facility is: the GM's too (owner's decision, 2026-12-28). */
const GM_FIELDS = Object.freeze({
  action: ["flags.wildpath.metal", "system.stages", "system.stage", "system.recipe"],
  gear: ["system.weight", "system.price", "system.slot", "system.armor", "flags.wildpath.metal", "system.stages", "system.stage", "system.recipe", "system.harvest"],
  facility: ["system.kind", "system.level", "system.hirelings", "system.order"]
});

/** Whether `changes` (nested, dotted or both, as Foundry takes them) write under `path`. */
function writes(changes, path) {
  return Object.entries(changes ?? {}).some(([key, value]) => (key === path) || key.startsWith(`${path}.`)
    || (path.startsWith(`${key}.`) && value && (typeof value === "object") && writes(value, path.slice(key.length + 1))));
}

/**
 * Whether `user`'s edit of what `document` does (its Action definition, its RuleElements) or of its GM_FIELDS must be
 * refused: only a GM changes them (owner's decision, 2026-10-30). The player is told so. Creating a document (a compendium drop, a level-up)
 * is not an edit. Edits from the browser console are not designed against.
 * @param {{name?: string, type?: string}} document
 * @param {object} changes
 * @param {{isGM?: boolean}|null} user
 * @param {{game?: any, ui?: any}} [options]
 * @returns {boolean}
 */
export function refusePlayerMechanics(document, changes, user, {game=globalThis.game, ui=globalThis.ui}={}) {
  if ( !user || user.isGM ) return false;
  const mechanics = MECHANICS.some(path => writes(changes, path));
  if ( !mechanics && !GM_FIELDS[document.type]?.some(path => writes(changes, path)) ) return false;
  ui?.notifications?.warn?.(noticeText(game?.i18n?.format?.(mechanics ? "WILDPATH.RULES.GmOnly" : "WILDPATH.RULES.GmOnlyFields", {name: document.name ?? ""}) ?? "Only the GM can change that."));
  return true;
}

/**
 * Whether `user`'s edit (`changes`) or deletion (none) of `item` must be refused: it takes off, unattunes or throws away
 * what an `Unremovable` rule holds to its creature, whichever sheet it comes from. A GM may; its player is told so.
 * shortcut: with no active GM an Action's own commit (it destroys its Item) runs on this client and looks the same, so only the
 * character sheet and a hand-over refuse then; mark the commit if GM-less play needs it.
 */
export function refuseRemoval(item, user, {changes=null, game=globalThis.game, ui=globalThis.ui}={}) {
  if ( !user || user.isGM || !item?.actor || !game?.users?.activeGM ) return false;
  const {active, attunement} = {active: changes?.["system.active"], attunement: changes?.["system.attunement"], ...changes?.system};
  const removes = !changes || ((active === false) && (item.system.active !== false))
    || ((attunement !== undefined) && (attunement !== "attuned") && (item.system.attunement === "attuned"));
  if ( !removes || !unremovable(item).length ) return false;
  ui?.notifications?.warn?.(noticeText(game?.i18n?.format?.("WILDPATH.SHEET.Unremovable", {name: item.name ?? ""}) ?? "It can't be removed."));
  return true;
}

/**
 * Whether `user`'s ending of `effect` must be refused: an effect row's `metadata.locked: true` is one its creature
 * cannot end itself (Hideous Laughter's Prone: "it can't end the Prone condition on itself"), so a player's Token HUD,
 * sheet toggle, delete, or effect sheet edit that switches it off, drops one of its statuses or changes its duration
 * leaves it. A GM may, and its own endings (its duration, a repeated save, concentration) run on the active GM; its
 * `endsWhen` endings (`{wildpath: {endedBy}}`, from endEffects on whichever client commits them) and a move that is no
 * ending (`{wildpath: {ended: false}}`, a condition handed to a possessed body) pass. Its player is told so.
 * So is a Prone in an encounter, which its creature leaves by paying for it (the common Stand).
 * @param {{name?: string, flags?: object, statuses?: Iterable<string>}} effect
 * @param {{isGM?: boolean}|null} user
 * @param {{changes?: object, options?: object, game?: any, ui?: any}} [options]   `changes` for an update, none for a
 *   deletion; `options` the operation's
 * @returns {boolean}
 */
export function refuseLockedEnding(effect, user, {changes=null, options=null, game=globalThis.game, ui=globalThis.ui}={}) {
  if ( !user || user.isGM ) return false;
  const locked = effect?.flags?.wildpath?.conditionEffect?.metadata?.locked === true;
  // shortcut: with no active GM an Action's own commit runs on this client and looks the same, so Prone is then left free;
  // mark the commit's deletions if GM-less play needs it.
  const unpaid = !locked && (effect?.system?.type === "prone") && Boolean(game?.users?.activeGM) && movementTracked(effect.parent, {game});
  if ( !locked && !unpaid ) return false;
  // Its own endsWhen ending (endEffects' `endedBy`) may commit on a player's client (a potion's `healed`).
  if ( (options?.wildpath?.ended === false) || (typeof options?.wildpath?.endedBy === "string") ) return false;
  if ( changes && !endsLocked(effect, changes) ) return false;
  ui?.notifications?.warn?.(noticeText(game?.i18n?.format?.(unpaid ? "WILDPATH.RULES.StandUp" : "WILDPATH.RULES.Locked", {name: effect.name ?? ""})
    ?? "Only the GM can end that."));
  return true;
}

/** Whether an update's `changes` (nested or dotted keys) would end a locked effect: off, a status dropped, its duration changed. */
function endsLocked(effect, changes) {
  if ( changes.disabled === true ) return true;
  const keys = Object.keys(changes);
  if ( keys.some(key => (key === "duration") || key.startsWith("duration.")) ) return true;
  if ( !("statuses" in changes) ) return false;
  const kept = new Set(changes.statuses ?? []);
  return [...(effect.statuses ?? [])].some(status => !kept.has(status));
}
