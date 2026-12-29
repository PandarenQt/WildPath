/**
 * Finding the hidden (2024 Search, Q18.2): a check of a skill its Action `finds` (`metadata.test.finds`: Search's Wisdom
 * (Perception)) ends every condition instance with a numeric `metadata.foundDC` its total meets (Hide's Invisible keeps its
 * Stealth total: common-actions.mts and the pipeline's landedEffects) on each creature but the searcher's allies whose
 * space its Token sees (tokenSees `space`), a GM-hidden Token aside: Q91 (a) and (b) defaults, being found ending it for
 * everyone. A hidden creature's `perceived` roll modes (the Cloak of Elvenkind's Disadvantage) count against it alone,
 * beside the searcher's own, and its Modifiers there are added to the total: its d20 is the searcher's with fresh dice where the modes differ (perceivedRoll,
 * perceivedTotal; Q91 (d) default). The active GM ends them (findHidden), reading the check from the card the Action's
 * roll posted (searchCheckOf), once per card; another client names the card to it (SEARCH_QUERY).
 * The same check shows everyone each hidden lasting area (a set trap: `persistence.foundDC`, `foundBy`) within
 * AREA_RANGE feet whose DC it meets, by its skill. The GMs are told once when a character's Passive Perception meets one it comes
 * near (noticeAreas). A check that disarms (the common Disarm) ends the seen area beside its creature when it meets its
 * `disarmDC`. shortcut: a failed one never springs the trap; its GM does, by moving the creature in.
 * Other uses: a fixed `foundDC` on any condition (a homebrew camouflage), another Action whose test `finds`.
 */

import {combineRollModes} from "../helpers/rolls.mjs";
import {claimCard, isRecentRoll} from "../helpers/chat-card-view-model.mjs";
import {requestShownDice} from "./foundry-digital-roll-provider.mjs";
import {tokenSees} from "./foundry-v14-senses.mjs";
import {disarmableArea, hiddenAreasWithin, revealArea} from "./foundry-v14-persistent-areas.mjs";
import {passivePerception} from "../helpers/breakdowns.mjs";
import {cardButton} from "../applications/card-button.mjs";

/** How near a hidden area must be to be found, in feet. */
const AREA_RANGE = 30;
export const SEARCH_QUERY = "wildpath.search";
const MODES = ["normal", "advantage", "disadvantage"];

/** A searcher's check as its card gives it (searchCheckOf), with `rollModes`, one per source. */
export interface SearchCheck {total: number; natural: number | null; rollMode: string; rollModes: readonly string[];
  naturalMinimum?: number | null; totalMinimum?: number | null}
/** An Action check's card (Actor#rollTest with `search`): its roll, its speaker and its rollTest flags. */
export interface SearchCard {id: string; timestamp?: number; speaker?: {scene?: string | null; token?: string | null};
  rolls?: readonly {total?: unknown; dice?: readonly {faces?: unknown; results?: readonly {result?: unknown; active?: boolean}[]}[]}[];
  flags?: {wildpath?: {searched?: boolean; rollTest?: {actorUuid?: string; skill?: string | null; search?: boolean | "areas" | "disarm"; rollModes?: unknown;
    naturalMinimum?: unknown; totalMinimum?: unknown}}};
  update?(data: unknown): Promise<unknown>}
interface HidingEffect {id: string; disabled?: boolean; flags?: {wildpath?: {conditionEffect?: {metadata?: {foundDC?: unknown}}}}}
interface SearchActor {effects?: Iterable<HidingEffect>; statuses?: Iterable<string>; system?: unknown;
  getRollModes?(domains: string[]): readonly {mode?: string}[];
  getStatistic?(domain: string, options: {auras: boolean}): {totalModifier?: number} | null;
  deleteEmbeddedDocuments?(type: string, ids: string[]): Promise<unknown>;
  testUserPermission?(user: unknown, level: string): boolean}
export interface SearchToken {id: string; uuid?: string; name?: string; hidden?: boolean; disposition?: number;
  parent?: {id?: string; tokens?: Iterable<SearchToken>} | null; actor?: (SearchActor & {uuid?: string}) | null}
type Roller = (formula: string, name: string) => Promise<number | null>;
interface SearchGame {user?: {id?: string; isGM?: boolean}; users?: {activeGM?: {id?: string; query?(name: string, data: unknown,
  options: unknown): Promise<unknown>} | null}; i18n: {format(key: string, data: Record<string, string>): string};
  messages?: {get(id: string): SearchCard | undefined}; scenes?: {get(id: string): {tokens?: {get(id: string): SearchToken | undefined}} | undefined}}

const gameOf = () => (globalThis as unknown as {game: SearchGame}).game;
/** The DC a search must meet to end it; none unless a number (an unresolved "check" is never found). */
const foundDC = (effect: HidingEffect) => {
  const dc = effect.flags?.wildpath?.conditionEffect?.metadata?.foundDC;
  return (typeof dc === "number") && Number.isFinite(dc) ? dc : null;
};

/**
 * The fresh dice a creature whose own modes make `net` needs beside a check rolled with `rolled`: none when they match;
 * one d20 beside a normal roll's (the lower or the higher of the two counts) or in place of a roll that kept one side's
 * die when `net` is normal; two in its place for the opposite mode, as it kept the other die of its two.
 */
export function perceivedRoll(rolled: string, net: string): string | null {
  if ( net === rolled ) return null;
  if ( (rolled === "normal") || (net === "normal") ) return "1d20";
  return (net === "advantage") ? "2d20kh" : "2d20kl";
}

/** The check's total against that creature, with what perceivedRoll's dice came to (`fresh`; null when none were needed). */
export function perceivedTotal(check: SearchCheck, net: string, fresh: number | null): number {
  const floor = Number(check.naturalMinimum) || 0;
  const counted = (die: number) => Math.max(die, floor);
  const minimum = Number(check.totalMinimum) || -Infinity;
  // shortcut: a typed total with no natural d20 keeps that total; upgrade if a physical roller can skip the die.
  if ( (fresh == null) || (check.natural == null) ) return Math.max(check.total, minimum);
  const d20 = (check.rollMode !== "normal") ? fresh : (net === "advantage") ? Math.max(check.natural, fresh) : Math.min(check.natural, fresh);
  return Math.max(check.total - counted(check.natural) + counted(d20), minimum);
}

/** A creature's fresh dice, rolled by the GM's dice and shown to the GM alone (it may stay hidden). */
async function rollFresh(formula: string, name: string) {
  const game = gameOf();
  const flavor = game.i18n.format("WILDPATH.SEARCH.Against", {name});
  const shown = await requestShownDice(formula, {title: flavor}) as {result: {total: number}; roll: {toMessage(data: unknown, options: unknown): Promise<unknown>}} | null;
  if ( !shown ) return null;
  const {foundry} = globalThis as unknown as {foundry: {utils: {escapeHTML(text: string): string}}};
  await shown.roll.toMessage({flavor: foundry.utils.escapeHTML(flavor)}, {messageMode: "gm"});
  return Number(shown.result.total);
}

/**
 * On the authority: what `check` by `token`'s creature finds, each creature found losing the instances whose `foundDC` its
 * total meets. A creature whose fresh dice are closed unrolled is not judged. Returns the Tokens found.
 */
export async function findHidden(token: SearchToken, check: SearchCheck, {roll=rollFresh}: {roll?: Roller} = {}) {
  const scene = token.parent;
  const found: SearchToken[] = [];
  for ( const other of [...(scene?.tokens ?? [])] ) {
    const actor = other.actor;
    // Being found ends it for everyone (Q91 (b)), so an ally (one disposition, as alliedTokens) finds no one; a neutral may.
    const allied = ((token.disposition ?? 0) * (other.disposition ?? 0) > 0) && (token.disposition === other.disposition);
    if ( !actor || (other.id === token.id) || other.hidden || allied ) continue;
    const hiding = [...(actor.effects ?? [])].filter(effect => !effect.disabled && (foundDC(effect) !== null));
    if ( !hiding.length || !tokenSees(scene, token, other, {space: true}) ) continue;
    const net = combineRollModes([...check.rollModes, ...(actor.getRollModes?.(["perceived"]) ?? [])]) as string;
    const formula = perceivedRoll(check.rollMode, net);
    const fresh = formula ? await roll(formula, other.name ?? "") : null;
    if ( formula && (fresh == null) ) continue;
    // What its own Modifiers on `perceived` make harder or easier to find of it: added to the searcher's total.
    const total = perceivedTotal(check, net, fresh) + (Number(actor.getStatistic?.("perceived", {auras: true})?.totalModifier) || 0);
    const ended = hiding.filter(effect => foundDC(effect)! <= total).map(effect => effect.id);
    if ( !ended.length ) continue;
    await actor.deleteEmbeddedDocuments?.("ActiveEffect", ended);
    found.push(other);
  }
  return found;
}

/**
 * The check an Action's card holds (the query's trust boundary): its roll's total and kept d20, and the sources' modes and
 * floors its rollTest flags name; null unless the card was rolled to search (`search`) and holds a roll.
 */
export function searchCheckOf(card: SearchCard | null | undefined): SearchCheck | null {
  const test = card?.flags?.wildpath?.rollTest;
  const roll = card?.rolls?.[0];
  if ( !test?.search || (typeof roll?.total !== "number") || !Number.isFinite(roll.total) ) return null;
  const natural = Number(roll.dice?.find(term => Number(term.faces) === 20)?.results?.find(result => result.active)?.result);
  const rollModes = (Array.isArray(test.rollModes) ? test.rollModes : []).map(String).filter(mode => MODES.includes(mode));
  const floor = (value: unknown) => ((Number(value) > 1) ? Number(value) : null);
  return {total: roll.total, natural: (Number.isInteger(natural) && (natural >= 1) && (natural <= 20)) ? natural : null,
    rollMode: combineRollModes(rollModes) as string, rollModes, naturalMinimum: floor(test.naturalMinimum), totalMinimum: floor(test.totalMinimum)};
}

/**
 * Who searches with `card` and with what check, when `user` may: a recent, unsearched card of a check rolled to search,
 * spoken by a Token whose creature rolled it and `user` owns. Null otherwise.
 */
function cardSearch(card: SearchCard | null | undefined, user: unknown) {
  const check = searchCheckOf(card);
  const speaker = card?.speaker ?? {};
  const token = (check && speaker.scene && speaker.token) ? gameOf().scenes?.get(speaker.scene)?.tokens?.get(speaker.token) ?? null : null;
  if ( !card || !check || !token?.actor || (token.actor.uuid !== card.flags?.wildpath?.rollTest?.actorUuid) || card.flags?.wildpath?.searched
    || !isRecentRoll(card) || !token.actor.testUserPermission?.(user, "OWNER") ) return null;
  return {token, check};
}

/**
 * The active GM's search from `card` for `user`: once per card (marked `searched` first), then a public card naming who
 * was found (none when no one was: the hidden stay unnamed). Null when refused.
 */
export async function searchCard(card: SearchCard | null | undefined, user: unknown, {roll=rollFresh}: {roll?: Roller} = {}) {
  if ( !card || !cardSearch(card, user) ) return null;
  return claimCard(card, async () => {
    const search = cardSearch(card, user);
    if ( !search ) return null;
    await card.update?.({"flags.wildpath.searched": true});
    const {token, check} = search;
    const {search: kind, skill} = card.flags!.wildpath!.rollTest!;
    const {ChatMessage, foundry} = globalThis as unknown as {ChatMessage: {create(data: unknown): Promise<unknown>; getSpeaker(data: unknown): unknown};
      foundry: {utils: {escapeHTML(text: string): string}}};
    const say = (key: string, data: Record<string, string>) => ChatMessage.create({speaker: ChatMessage.getSpeaker({token}),
      content: `<p>${foundry.utils.escapeHTML(gameOf().i18n.format(key, {name: token.name ?? "", ...data}))}</p>`});
    if ( kind === "disarm" ) {
      const trap = disarmableArea(token as never);
      if ( !trap ) return [];
      const done = check.total >= trap.flag.persistence.disarmDC!;
      if ( done ) await trap.region.delete();
      await say(`WILDPATH.SEARCH.${done ? "Disarmed" : "NotDisarmed"}`, {trap: trap.flag.label});
      return done ? [{name: trap.flag.label}] : [];
    }
    const areas = hiddenAreasWithin(token as never, AREA_RANGE).filter(({flag: {persistence}}) =>
      ((persistence.foundBy ?? "perception") === skill) && (persistence.foundDC! <= check.total));
    for ( const {region} of areas ) await revealArea(region);
    const found: {name?: string}[] = [...((kind === true) ? await findHidden(token, check, {roll}) : []), ...areas.map(({flag}) => ({name: flag.label}))];
    if ( found.length ) await say("WILDPATH.SEARCH.Found", {found: found.map(other => other.name ?? "").join(", ")});
    return found;
  });
}

/** The hidden areas now being told to the GMs, by uuid: moves that end together must not each tell of one before its flag is saved. */
const telling = new Set<string | undefined>();

/**
 * After a creature's move, on the active GM's client: each hidden area it came near that Perception finds and a character's
 * Passive Perception meets is told to the GMs, once per area, with a button that shows it to everyone (onNoticeCardRender).
 */
export async function noticeAreas(token: SearchToken | null | undefined) {
  const actor = token?.actor as {type?: string} | null | undefined;
  if ( !token || (actor?.type !== "character") ) return;
  const uuidOf = (region: unknown) => (region as {uuid?: string}).uuid;
  const near = hiddenAreasWithin(token as never, AREA_RANGE).filter(({region, flag}) => !telling.has(uuidOf(region)) && ((flag.persistence.foundBy ?? "perception") === "perception")
    && !(region as {flags?: {wildpath?: {noticed?: boolean}}}).flags?.wildpath?.noticed);
  if ( !near.length ) return;
  const passive = passivePerception(actor as never);
  const {ChatMessage, foundry} = globalThis as unknown as {ChatMessage: {create(data: unknown): Promise<unknown>;
    getWhisperRecipients(name: string): {id: string}[]}; foundry: {utils: {escapeHTML(text: string): string}}};
  const found = near.filter(({flag}) => flag.persistence.foundDC! <= passive);
  for ( const {region} of found ) telling.add(uuidOf(region));
  try {
    for ( const {region, flag} of found ) {
      await region.update({"flags.wildpath.noticed": true});
      const text = gameOf().i18n.format("WILDPATH.SEARCH.Noticed", {name: token.name ?? "", trap: flag.label, passive: String(passive),
        dc: String(flag.persistence.foundDC)});
      await ChatMessage.create({content: `<p>${foundry.utils.escapeHTML(text)}</p>`, whisper: ChatMessage.getWhisperRecipients("GM").map(user => user.id),
        flags: {wildpath: {noticed: uuidOf(region)}}});
    }
  } finally {
    for ( const {region} of found ) telling.delete(uuidOf(region));
  }
}

/** Gives that card, in a GM's chat, its button while its area is still there. */
export function onNoticeCardRender(message: {flags?: {wildpath?: {noticed?: string}}}, html: HTMLElement) {
  const {game, fromUuidSync} = globalThis as unknown as {game: SearchGame & {i18n: {localize(key: string): string}}; fromUuidSync(uuid: string): unknown};
  const uuid = message.flags?.wildpath?.noticed;
  if ( !uuid || !game.user?.isGM || !fromUuidSync(uuid) ) return;
  cardButton(html, game.i18n.localize("WILDPATH.SEARCH.Show"), () => {
    const region = fromUuidSync(uuid);
    return region && revealArea(region as never);
  });
}

/**
 * From the searcher's client once its check's card is posted (documents/item.mjs): the active GM searches from it, here or
 * asked. The GM answers at once, as its fresh dice may wait on a prompt longer than a query lives.
 */
export async function searchHidden(messageId: string) {
  const game = gameOf();
  if ( game.users?.activeGM?.id === game.user?.id ) return void await searchCard(game.messages?.get(messageId), game.user);
  await game.users?.activeGM?.query?.(SEARCH_QUERY, {messageId}, {timeout: 15000})?.catch(() => null);
}

/** The GM's query handler: a search from a card its server-attested sender may search with. Called at `init`. */
export function registerSearch() {
  const {CONFIG} = globalThis as unknown as {CONFIG: {queries: Record<string, unknown>}};
  CONFIG.queries[SEARCH_QUERY] = (data: {messageId?: unknown} = {}, {user}: {user?: unknown} = {}) => {
    const game = gameOf();
    const card = game.user?.isGM ? game.messages?.get(String(data.messageId)) : null;
    if ( !cardSearch(card, user) ) return {ok: false};
    void searchCard(card, user).catch(error => console.warn("Wild Path | The search failed", error));
    return {ok: true};
  };
}
