/**
 * Party rest (2026-10-21): a GM tool among the Token controls that rests every player character at once, a Short Rest
 * (1 hour) or a Long Rest (8 hours), and moves the world's time on by that much, so what lasts hours runs out. Each
 * creature rests by its own rules (`Actor#rest`: 2024, a rest at 0 Hit Points gives no benefit); its player spends
 * its Hit Dice from its sheet (Spend Hit Dice, which does not rest again). After a Long Rest its player is asked what its
 * features let it change (offerRestPicks). An interrupted rest is the GM's call: resting again, or not at all.
 */
import {playerOf} from "../adapters/foundry-v14-automation-dispatcher.mjs";
import {restSwapsOf, spellSwapsOf} from "../helpers/level-up.mjs";
import {format, gmTool, localize} from "./gm-tool.mjs";

export const REST_PICKS_QUERY = "wildpath.restPicks";
const HOURS = Object.freeze({shortRest: 1, longRest: 8});

/**
 * The characters a player owns: the party (resting, encounter budgets and XP, Bastion turns, crafting, Heroic Inspiration
 * payers). A summoned creature is never one, a copy of a character included (Q137 (f)).
 */
export function partyMembers(actors=[]) {
  return [...actors].filter(actor => (actor?.type === "character") && actor.hasPlayerOwner && (actor.system?.companion?.kind !== "summon"));
}

/** The window for what a creature may change after a Long Rest (loaded here: it reaches the Actor classes). */
const askRestPicks = async actor => (await import("./level-up.mjs")).changeRestPicks(actor);

/**
 * After a Long Rest, ask what its features and classes let it change (`flags.wildpath.restSwap`: a Weapon Mastery; its spells), if any: a player who
 * took the rest here, or on a GM's client its player, on theirs. With no player of its connected, the GM is asked for the one
 * creature rested from its sheet, and no one in a Party Rest (`party`).
 */
export async function offerRestPicks(actor, {party=false, ask=askRestPicks}={}) {
  if ( !restSwapsOf(actor.items ?? [], {skills: []}).length && !spellSwapsOf(actor.items ?? []).length ) return;
  const {game} = globalThis;
  const users = [...(game.users?.values?.() ?? [])];
  const player = !game.user.isGM ? game.user : (users.find(user => user.active && !user.isGM && (user.character?.id === actor.id)
    && actor.testUserPermission(user, "OWNER"))
    ?? users.find(user => user.id === playerOf(game, actor)));
  if ( player && (player !== game.user) ) await player.query(REST_PICKS_QUERY, {actorUuid: actor.uuid});
  else if ( player || !party ) await ask(actor);
}

/** 2024: "you must wait at least 16 hours before starting another" Long Rest. */
const BETWEEN_LONG_RESTS = 16 * 3600;

/**
 * Those of `actors` whose last Long Rest (`flags.wildpath.longRestAt`, the world time it ended) is less than 16 hours ago.
 * The rest is not refused: a table may not move the world's clock.
 */
export function restedLately(actors, now=Number(globalThis.game?.time?.worldTime) || 0) {
  return actors.filter(actor => {
    const at = actor.flags?.wildpath?.longRestAt;
    return Number.isFinite(at) && (now >= at) && (now - at < BETWEEN_LONG_RESTS);
  });
}

/** A Long Rest question's line for them, as HTML; "" when no one rested lately. */
export function earlyRestText(actors) {
  const names = restedLately(actors).map(actor => actor.name).join(", ");
  return names ? `<p class="hint">${globalThis.foundry.utils.escapeHTML(format("WILDPATH.REST.Early", {names}))}</p>` : "";
}

/**
 * One creature's rest (`Actor#rest`); a Long Rest also ends its day of travel (journey.mjs) and offers what it may change
 * (offerRestPicks; not waited for). In a `party` rest the world's clock counts the hours for a stable creature, so its rest
 * counts none. False when a Forbid barred it.
 */
export async function restActor(kind, actor, {party=false}={}) {
  // Read before it: a rest that gave no benefit (at 0 Hit Points) changes nothing.
  const benefits = actor.restBenefits?.(kind) !== false;
  if ( (await actor.rest(kind, party ? {hours: 0} : undefined)) === false ) return false;
  if ( (kind === "longRest") && actor.flags?.wildpath?.travelled ) await actor.unsetFlag("wildpath", "travelled");
  // Its end: a `party` rest moves the clock on after it.
  if ( (kind === "longRest") && benefits ) await actor.setFlag?.("wildpath", "longRestAt",
    (Number(globalThis.game?.time?.worldTime) || 0) + (party ? HOURS.longRest * 3600 : 0));
  if ( (kind === "longRest") && benefits ) void offerRestPicks(actor, {party})
    .catch(error => console.warn(`Wild Path | ${actor.name} was not asked what it changes after its Long Rest`, error));
  return true;
}

/**
 * Rest each of `actors` (`shortRest` or `longRest`), then move the world's time on; returns who rested: not one a Forbid
 * barred (`Actor#rest` false).
 */
export async function restParty(kind, {actors=partyMembers(globalThis.game?.actors ?? []), time=globalThis.game?.time}={}) {
  if ( !HOURS[kind] ) return [];
  const rested = [];
  for ( const actor of actors ) if ( await restActor(kind, actor, {party: true}) ) rested.push(actor);
  await time?.advance?.(HOURS[kind] * 3600);
  return rested;
}

/** Say in the chat who rested, one alone as its speaker; of creatures no player owns, only the GMs read it. */
export async function announceRest(kind, actors) {
  const ChatMessage = globalThis.ChatMessage;
  await ChatMessage?.create?.({...((actors.length === 1) ? {speaker: ChatMessage.getSpeaker({actor: actors[0]})} : {}),
    content: globalThis.foundry.utils.escapeHTML(globalThis.game.i18n.format("WILDPATH.REST.PartyRested",
    {rest: localize(kind === "longRest" ? "WILDPATH.REST.Long" : "WILDPATH.REST.Short"), names: actors.map(actor => actor.name).join(", ")})),
  whisper: actors.some(actor => actor.hasPlayerOwner) ? [] : ChatMessage.getWhisperRecipients("GM").map(user => user.id)});
}

/** Ask the GM which rest, then take it, and say so in the chat. */
async function askAndRest() {
  const DialogV2 = globalThis.foundry?.applications?.api?.DialogV2;
  const kind = await DialogV2?.wait?.({classes: ["wildpath", "themed", "theme-light"], position: {width: 400},
    window: {title: localize("WILDPATH.REST.Party")}, content: `<p>${localize("WILDPATH.REST.PartyHint")}</p>${earlyRestText(partyMembers(globalThis.game.actors))}`,
    buttons: [{action: "shortRest", label: localize("WILDPATH.REST.Short")}, {action: "longRest", label: localize("WILDPATH.REST.Long")},
      {action: "cancel", label: localize("Cancel")}]});
  if ( !HOURS[kind] ) return;
  const rested = await restParty(kind);
  // Each barred creature already warned; with none rested there is no one to name.
  if ( rested.length ) await announceRest(kind, rested);
}

/** The Party Rest tool, and a GM's question to a creature's player after its Long Rest. Called at `init`. */
export function registerPartyRest() {
  const queries = globalThis.CONFIG?.queries;
  // Answered at once: the player may take longer than a query lives.
  if ( queries ) queries[REST_PICKS_QUERY] = ({actorUuid}={}, {user}={}) => {
    const actor = globalThis.fromUuidSync(actorUuid);
    if ( !user?.isGM || !actor?.isOwner ) return {ok: false};
    void askRestPicks(actor);
    return {ok: true};
  };
  gmTool({name: "partyRest", title: "WILDPATH.REST.Party", icon: "fa-solid fa-campground", run: askAndRest});
}
