import {countedRollTotal} from "../helpers/rolls.mjs";
import {partyMembers} from "./party-rest.mjs";

/**
 * Journeys (2024 DMG travel, 2026-10-22): a GM tool among the Token controls. The party travels some hours at a pace:
 * - Fast 4, Normal 3, Slow 2 miles an hour. Fast: Disadvantage on Wits (Perception), (Survival) and Agility (Stealth)
 *   checks; Normal: on Stealth only; Slow: Advantage on Perception and Survival. An effect on each player character says so
 *   for an hour from its arrival: the whole journey passes at once, so what it meets is met there.
 * - Past 8 hours a day is a forced march: for each hour beyond, each character makes a Fortitude save, DC 10 + 1 for each
 *   hour past 8, and gains 1 Exhaustion level on a failure. The day's earlier journeys count: each character keeps its hours
 *   and its arrival (`flags.wildpath.travelled`), until a Long Rest or 8 hours without travel.
 * - The world's time moves on by those hours, and the chat says how far the party went.
 * shortcut: navigation, foraging and terrain (difficult terrain halving the distance) are the GM's; upgrade with a route.
 */

export const PACES = Object.freeze({
  fast: {mph: 4, mode: "disadvantage", domains: ["check.perception", "check.survival", "check.stealth"]},
  normal: {mph: 3, mode: "disadvantage", domains: ["check.stealth"]},
  slow: {mph: 2, mode: "advantage", domains: ["check.perception", "check.survival"]}
});

const wholeHours = value => Math.max(Math.floor(Number(value) || 0), 0);

/** The hours a traveler has already travelled on the day it is `now` (world time): none once 8 hours have passed since. */
export function travelledToday(actor, now) {
  const {hours, at} = actor.flags?.wildpath?.travelled ?? {};
  const since = now - at;
  return (since >= 0) && (since < 8 * 3600) ? wholeHours(hours) : 0;
}

/** How far a journey of `hours` at `pace` goes, and the DCs of its hours past the day's 8, `already` travelled that day. */
export function journeyPlan(pace, hours, already=0) {
  const h = wholeHours(hours);
  const speed = PACES[pace] ?? PACES.normal;
  return {miles: speed.mph * h, forcedMarch: Array.from({length: h}, (_, index) => wholeHours(already) + index + 1 - 8)
    .filter(past => past > 0).map(past => 10 + past)};
}

/** The pace's effect on a traveler: the roll mode of the checks it changes, for an hour. */
export function paceEffect(pace, name) {
  const {mode, domains} = PACES[pace] ?? PACES.normal;
  return {type: "effect", name, img: "icons/environment/wilderness/terrain-forest-gray.webp", duration: {value: 1, units: "hours"},
    system: {ruleElements: [{schemaVersion: 1, id: `pace-${pace}`, type: "RollMode", data: {domains: [...domains], mode}}]}};
}

/**
 * The journey: each member's forced march, then time moves on and each gets its pace's effect. `already`: the hours each has
 * travelled today, when the GM says so; else each one's own count. Returns what happened.
 */
export async function travel({pace, hours, actors, already=null, time=globalThis.game?.time, i18n=globalThis.game?.i18n}) {
  const {miles} = journeyPlan(pace, hours);
  const now = Number(time?.worldTime) || 0;
  const before = new Map(actors.map(actor => [actor, already ?? travelledToday(actor, now)]));
  const effect = paceEffect(pace, i18n?.format?.("WILDPATH.JOURNEY.Pace", {pace: i18n.localize(`WILDPATH.JOURNEY.${pace}`)})
    ?? pace);
  const exhausted = [];
  for ( const actor of actors ) {
    for ( const old of [...(actor.effects ?? [])].filter(entry => entry.flags?.wildpath?.journeyPace) ) await old.delete();
    // The situations its rules ask about ("against a forced march") are asked on its first save and hold for the rest.
    let situations = null;
    for ( const dc of journeyPlan(pace, hours, before.get(actor)).forcedMarch ) {
      const roll = await actor.rollTest?.({save: "fortitude", judged: true, asks: true, situations});
      if ( roll ) situations ??= roll.situations ?? [];
      const total = countedRollTotal(roll);
      // A roll closed unrolled (physical dice) is no failure.
      if ( (total != null) && !(total >= dc) ) {
        await actor.toggleCondition?.("exhaustion");
        exhausted.push(actor.name);
      }
    }
  }
  const seconds = wholeHours(hours) * 3600;
  await time?.advance?.(seconds);
  // Only now: made before, it would run out as the clock moves.
  for ( const actor of actors ) {
    await actor.createEmbeddedDocuments("ActiveEffect", [{...effect, flags: {wildpath: {journeyPace: pace}}}]);
    await actor.setFlag("wildpath", "travelled", {hours: wholeHours(before.get(actor)) + wholeHours(hours), at: now + seconds});
  }
  return {miles, exhausted};
}

async function askAndTravel() {
  const game = globalThis.game;
  const DialogV2 = globalThis.foundry?.applications?.api?.DialogV2;
  const actors = partyMembers(game.actors);
  const travelled = Math.max(0, ...actors.map(actor => travelledToday(actor, game.time.worldTime)));
  const row = (name, label, field) => `<div class="form-group"><label for="wildpath-journey-${name}">${game.i18n.localize(label)}</label>
    <div class="form-fields">${field}</div></div>`;
  const number = (name, value, limits) =>
    `<input id="wildpath-journey-${name}" type="number" name="${name}" value="${value}" ${limits} step="1">`;
  const pace = key => `<option value="${key}"${key === "normal" ? " selected" : ""}>${game.i18n.localize(`WILDPATH.JOURNEY.${key}`)}</option>`;
  const answer = await DialogV2?.input?.({classes: ["wildpath", "themed", "theme-light"],
    window: {title: game.i18n.localize("WILDPATH.JOURNEY.Title")},
    content: `<p>${game.i18n.localize("WILDPATH.JOURNEY.Hint")}</p>
      ${row("pace", "WILDPATH.JOURNEY.PaceLabel", `<select id="wildpath-journey-pace" name="pace">${Object.keys(PACES).map(pace).join("")}</select>`)}
      ${row("hours", "WILDPATH.JOURNEY.Hours", number("hours", 8, 'min="1" max="24"'))}
      ${row("already", "WILDPATH.JOURNEY.Already", number("already", travelled, 'min="0"'))}`,
    rejectClose: false});
  if ( !answer?.pace || !(Number(answer.hours) > 0) ) return;
  // Left as shown, each character keeps its own count, which may be lower.
  const already = [null, undefined, travelled].includes(answer.already) ? null : wholeHours(answer.already);
  const result = await travel({pace: answer.pace, hours: Number(answer.hours), actors, already});
  await globalThis.ChatMessage?.create?.({content: game.i18n.format("WILDPATH.JOURNEY.Done", {miles: result.miles, hours: answer.hours,
    pace: game.i18n.localize(`WILDPATH.JOURNEY.${answer.pace}`)}) + (result.exhausted.length
    ? ` ${game.i18n.format("WILDPATH.JOURNEY.Exhausted", {names: [...new Set(result.exhausted)].join(", ")})}` : "")});
}

export function registerJourney() {
  globalThis.Hooks?.on?.("getSceneControlButtons", controls => {
    const tokens = controls?.tokens;
    if ( !tokens?.tools || !globalThis.game?.user?.isGM ) return;
    tokens.tools.journey = {name: "journey", title: "WILDPATH.JOURNEY.Title", icon: "fa-solid fa-route", button: true,
      order: Object.keys(tokens.tools).length + 1, onChange: () => void askAndTravel()};
  });
}
