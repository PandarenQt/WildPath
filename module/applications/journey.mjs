import {WILDPATH} from "../config.mjs";
import {countedRollTotal} from "../helpers/rolls.mjs";
import {eatAndDrink} from "../helpers/supplies.mjs";
import {longUseText} from "../helpers/action-definition-summary.mjs";
import {isDead, partyMembers} from "./party-rest.mjs";
import {gmTool, keepOnScreen} from "./gm-tool.mjs";

/**
 * Journeys (2024 DMG travel, 2026-10-22): a GM tool among the Token controls. The party travels some hours at a pace:
 * - Fast 4, Normal 3, Slow 2 miles an hour. Fast: Disadvantage on Wits (Perception), (Survival) and Agility (Stealth)
 *   checks; Normal: on Stealth only; Slow: Advantage on Perception and Survival. An effect on each player character says so
 *   for an hour from its arrival: the whole journey passes at once, so what it meets is met there.
 * - Past 8 hours a day is a forced march: for each hour beyond, each character makes a Fortitude save, DC 10 + 1 for each
 *   hour past 8, and gains 1 Exhaustion level on a failure. The day's earlier journeys count: each character keeps its hours
 *   and its arrival (`flags.wildpath.travelled`), until a Long Rest or 8 hours without travel.
 * - Aboard a vehicle the party goes at the vehicle's own travel Speed, with no forced march and no pace effect; only the
 *   characters aboard travel.
 * - The world's time moves on by those hours, and the chat says how far the party went.
 * - Optional, each off unless the GM fills it in (2026-12-29): a factor on the distance for the terrain, the slowest member's
 *   Speed in place of the pace's (Speed / 10 miles an hour at a normal pace), a save each hour or once against 1 Exhaustion
 *   level (`trial`), a foraging check (`forage`), and an encounter roll every so many hours (`encounter`). The last three
 *   count aboard a vehicle too.
 * - With the world setting `travelSupplies` each traveler uses a day's food and water (helpers/supplies.mjs), unless the GM
 *   clears the checkbox; one that finds something by foraging needs none.
 * shortcut: navigation, and what else a forager finds, are the GM's; upgrade with a route.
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

/** The factor of the slowest of `actors` on a pace's distance: a walking Speed of 30 feet is a pace's own. */
export const slowestFactor = actors => actors.length
  ? Math.min(...actors.map(actor => Math.max(Number(actor.system?.speeds?.walk) || 0, 0))) / 30 : 1;

/** The hours of a journey of `hours` at which something happening every `every` hours does: 4 and 8 of 9 hours, every 4. */
export const hoursEvery = (hours, every) => (wholeHours(every) > 0)
  ? Array.from({length: Math.floor(wholeHours(hours) / wholeHours(every))}, (_, index) => (index + 1) * wholeHours(every)) : [];

/**
 * How far a journey of `hours` at `pace` goes, `factor` its terrain's and its slowest member's, and the DCs of its hours past
 * the day's 8, `already` travelled that day.
 */
export function journeyPlan(pace, hours, already=0, {factor=1}={}) {
  const h = wholeHours(hours);
  const speed = PACES[pace] ?? PACES.normal;
  // Rounded: a third of a mile doesn't multiply cleanly.
  return {miles: Number((speed.mph * h * factor).toFixed(2)), forcedMarch: Array.from({length: h}, (_, index) => wholeHours(already) + index + 1 - 8)
    .filter(past => past > 0).map(past => 10 + past)};
}

/** The pace's effect on a traveler: the roll mode of the checks it changes, for an hour. */
export function paceEffect(pace, name) {
  const {mode, domains} = PACES[pace] ?? PACES.normal;
  return {type: "effect", name, img: "icons/environment/wilderness/terrain-forest-gray.webp", duration: {value: 1, units: "hours"},
    system: {ruleElements: [{schemaVersion: 1, id: `pace-${pace}`, type: "RollMode", data: {domains: [...domains], mode}}]}};
}

/** A new journey ends the last one's pace. */
async function endPace(actor) {
  for ( const old of [...(actor.effects ?? [])].filter(entry => entry.flags?.wildpath?.journeyPace) ) await old.delete();
}

/** Whether `actor` is aboard `vehicle`. */
const isAboard = (vehicle, actor) => (vehicle.system.aboard ?? []).some(entry => entry.actorUuid === actor.uuid);

/** The vehicles that can carry any of `actors` on a journey: the world's, and those of the Tokens on `scene`. */
export function journeyVehicles(actors, {vehicles=[], scene=null}={}) {
  // A ship from the compendium has an unlinked Token: who boarded there is on that Token's own Actor.
  return [...new Set([...vehicles, ...[...(scene?.tokens ?? [])].map(token => token.actor)])].filter(actor =>
    (actor?.type === "vehicle") && (actor.system.travelSpeed > 0) && actors.some(member => isAboard(actor, member)));
}

/** `actor`'s saves against `dcs` in turn, 1 Exhaustion level for each it fails. Returns how many it failed. */
async function exhaustingSaves(actor, save, dcs) {
  // The situations its rules ask about ("against a forced march") are asked on its first save and hold for the rest.
  let situations = null;
  let failed = 0;
  for ( const dc of dcs ) {
    // Its sixth level kills it.
    if ( isDead(actor) ) break;
    const roll = await actor.rollTest?.({save, judged: true, asks: true, situations});
    if ( roll ) situations ??= roll.situations ?? [];
    const total = countedRollTotal(roll);
    // A roll closed unrolled (physical dice) is no failure.
    if ( (total != null) && !(total >= dc) ) {
      await actor.toggleCondition?.("exhaustion");
      failed++;
    }
  }
  return failed;
}

/**
 * What a journey of `hours` asks of each of `actors` besides a forced march: `trial` (`{ability, dc, each: "hour"|"journey",
 * rises}`), a save each hour or once, its DC 1 higher each time when it `rises`; and `forage` (`{skill, dc}`), one check, with the
 * pace's own roll mode; and `supplies`, the day's food and water, `now` the world time it starts. Returns the names of those
 * worn out, of those who found something and, with `supplies`, of those without enough (`unfed`; null when nobody needed any).
 */
export async function hardships({actors, hours, pace=null, trial=null, forage=null, supplies=false, now=0}) {
  const [worn, foraged, fed] = [[], [], []];
  const {mode, domains=[]} = PACES[pace] ?? {};
  for ( const actor of actors ) {
    const saves = !trial ? [] : Array.from({length: (trial.each === "hour") ? wholeHours(hours) : 1}, (_, index) => trial.dc + (trial.rises ? index : 0));
    if ( await exhaustingSaves(actor, trial?.ability, saves) ) worn.push(actor.name);
    if ( !forage || isDead(actor) ) continue;
    const total = countedRollTotal(await actor.rollTest?.({skill: forage.skill, judged: true,
      ...(domains.includes(`check.${forage.skill}`) ? {rollMode: mode} : {})}));
    if ( (total != null) && (total >= forage.dc) ) {
      foraged.push(actor.name);
      fed.push(actor);
    }
  }
  return {worn, foraged, ...(supplies ? {unfed: await eatAndDrink({actors, now, until: now + (wholeHours(hours) * 3600), foraged: fed})} : {})};
}

/**
 * The encounter rolls of a journey, told to the GMs only: every `every` hours a d20, an encounter on `from` or higher (none
 * given: always), and what the RollTable `table` gives, if any. Returns the hours at which there is one.
 */
export async function encounterRolls({hours, every, from=null, table=null}, {game=globalThis.game}={}) {
  const met = [];
  for ( const hour of hoursEvery(hours, every) ) {
    if ( from && !((await new globalThis.Roll("1d20").evaluate()).total >= from) ) continue;
    met.push(hour);
    await globalThis.ChatMessage.create({content: globalThis.foundry.utils.escapeHTML(game.i18n.format("WILDPATH.JOURNEY.Encounter", {hour}))}, {messageMode: "gm"});
    // Its card without the roll: Foundry shows players a card for every private roll.
    const {results=[]} = (await table?.draw?.({displayChat: false})) ?? {};
    if ( results.length ) await table.toMessage(results, {messageOptions: {messageMode: "gm"}});
  }
  return met;
}

/** A journey aboard `vehicle`: time moves on, and those of `actors` aboard go that far. Returns the miles, who went and who stayed. */
export async function sail({vehicle, hours, actors, trial=null, forage=null, supplies=false, time=globalThis.game?.time}) {
  const travelers = actors.filter(actor => isAboard(vehicle, actor));
  const met = await hardships({actors: travelers, hours, trial, forage, supplies, now: Number(time?.worldTime) || 0});
  for ( const actor of travelers ) await endPace(actor);
  await time?.advance?.(wholeHours(hours) * 3600);
  // Rounded: a Rowboat goes 1.5 miles an hour, and other fractions don't multiply cleanly.
  return {miles: Number((vehicle.system.travelSpeed * wholeHours(hours)).toFixed(2)), travelers, ...met,
    left: actors.filter(actor => !travelers.includes(actor))};
}

/**
 * The journey: each member's forced march, then time moves on and each gets its pace's effect. `already`: the hours each has
 * travelled today, when the GM says so; else each one's own count. `terrain` is a factor on the distance, `slowest` whether
 * the slowest member's Speed sets it; `trial` and `forage` are hardships'. Returns what happened, those the forced march
 * wore out (`exhausted`) apart from those the trial did (`worn`).
 */
export async function travel({pace, hours, actors, already=null, terrain=1, slowest=false, trial=null, forage=null, supplies=false, time=globalThis.game?.time, i18n=globalThis.game?.i18n}) {
  const {miles} = journeyPlan(pace, hours, 0, {factor: terrain * (slowest ? slowestFactor(actors) : 1)});
  const now = Number(time?.worldTime) || 0;
  const before = new Map(actors.map(actor => [actor, already ?? travelledToday(actor, now)]));
  const effect = paceEffect(pace, i18n?.format?.("WILDPATH.JOURNEY.Pace", {pace: i18n.localize(`WILDPATH.JOURNEY.${pace}`)})
    ?? pace);
  const exhausted = [];
  for ( const actor of actors ) {
    await endPace(actor);
    if ( await exhaustingSaves(actor, "fortitude", journeyPlan(pace, hours, before.get(actor)).forcedMarch) ) exhausted.push(actor.name);
  }
  const met = await hardships({actors, hours, pace, trial, forage, supplies, now});
  const seconds = wholeHours(hours) * 3600;
  await time?.advance?.(seconds);
  // Only now: made before, it would run out as the clock moves.
  for ( const actor of actors ) {
    await actor.createEmbeddedDocuments("ActiveEffect", [{...effect, flags: {wildpath: {journeyPace: pace}}}]);
    await actor.setFlag("wildpath", "travelled", {hours: wholeHours(before.get(actor)) + wholeHours(hours), at: now + seconds});
  }
  return {miles, exhausted, ...met};
}

/** How far in how long, counted in words ("3 miles", "1 hour"). */
const covered = (miles, hours) => ({miles: longUseText({value: miles, units: "miles"}), hours: longUseText({value: hours, units: "hours"})});

/** What the dialog's `answer` adds to a journey, each null or its default when left empty. */
export function journeyOptions(answer) {
  const dc = Math.floor(Number(answer.trialDc)) || 0;
  const forage = Math.floor(Number(answer.forageDc)) || 0;
  return {terrain: (Number(answer.terrain) > 0) ? Number(answer.terrain) / 100 : 1, slowest: Boolean(answer.slowest),
    trial: (dc > 0) ? {ability: answer.trialAbility, dc, each: (answer.trialEach === "hour") ? "hour" : "journey", rises: Boolean(answer.trialRises)} : null,
    forage: (forage > 0) ? {skill: answer.forageSkill, dc: forage} : null,
    ...(answer.supplies ? {supplies: true} : {}),
    encounter: (wholeHours(answer.encounterEvery) > 0)
      ? {every: wholeHours(answer.encounterEvery), from: wholeHours(answer.encounterFrom) || null, table: answer.encounterTable || null} : null};
}

/** The dialog's optional rows, closed until opened. */
function optionRows(row) {
  const {i18n} = globalThis.game;
  const {escapeHTML} = globalThis.foundry.utils;
  const field = (name, label, attributes) => row(name, `WILDPATH.JOURNEY.${label}`, `<input id="wildpath-journey-${name}" name="${name}" ${attributes}>`);
  const select = (name, label, choices, chosen) => row(name, `WILDPATH.JOURNEY.${label}`, `<select id="wildpath-journey-${name}" name="${name}">${choices.map(([key, text]) =>
    `<option value="${key}"${(key === chosen) ? " selected" : ""}>${escapeHTML(i18n.localize(text))}</option>`).join("")}</select>`);
  const labels = entries => Object.entries(entries).map(([key, {label}]) => [key, label]);
  return `<details><summary>${i18n.localize("WILDPATH.JOURNEY.More")}</summary><p class="hint">${i18n.localize("WILDPATH.JOURNEY.MoreHint")}</p>
    ${field("terrain", "Terrain", 'type="number" value="100" min="1" step="1"')}
    ${field("slowest", "Slowest", 'type="checkbox"')}
    ${field("trialDc", "TrialDC", 'type="number" min="1" step="1"')}
    ${select("trialAbility", "TrialAbility", labels(WILDPATH.ABILITIES), "fortitude")}
    ${select("trialEach", "TrialEach", [["hour", "WILDPATH.JOURNEY.EachHour"], ["journey", "WILDPATH.JOURNEY.EachJourney"]], "hour")}
    ${field("trialRises", "TrialRises", 'type="checkbox"')}
    ${field("forageDc", "ForageDC", 'type="number" min="1" step="1"')}
    ${select("forageSkill", "ForageSkill", labels(WILDPATH.SKILLS), "survival")}
    ${field("encounterEvery", "EncounterEvery", 'type="number" min="1" max="24" step="1"')}
    ${field("encounterFrom", "EncounterFrom", 'type="number" min="1" max="20" step="1"')}
    ${row("encounterTable", "WILDPATH.JOURNEY.EncounterTable", '<document-tags id="wildpath-journey-encounterTable" name="encounterTable" type="RollTable" single></document-tags>')}
  </details>`;
}

async function askAndTravel() {
  const game = globalThis.game;
  const {applications: {api: {DialogV2}}, utils: {escapeHTML}} = globalThis.foundry;
  // The dead go nowhere: they roll nothing, and their Speed of 0 does not hold up the party.
  const actors = partyMembers(game.actors).filter(actor => !isDead(actor));
  const vehicles = journeyVehicles(actors, {vehicles: game.actors, scene: game.scenes?.viewed});
  const travelled = Math.max(0, ...actors.map(actor => travelledToday(actor, game.time.worldTime)));
  const row = (name, label, field) => `<div class="form-group"><label for="wildpath-journey-${name}">${game.i18n.localize(label)}</label>
    <div class="form-fields">${field}</div></div>`;
  const number = (name, value, limits) =>
    `<input id="wildpath-journey-${name}" type="number" name="${name}" value="${value}" ${limits} step="1">`;
  const pace = key => `<option value="${key}"${key === "normal" ? " selected" : ""}>${game.i18n.localize(`WILDPATH.JOURNEY.${key}`)}</option>`;
  const aboard = vehicles.length ? `<optgroup label="${game.i18n.localize("WILDPATH.JOURNEY.Aboard")}">${vehicles.map((vehicle, index) =>
    `<option value="vehicle:${index}">${escapeHTML(game.i18n.format("WILDPATH.JOURNEY.VehicleSpeed",
      {name: vehicle.name, mph: vehicle.system.travelSpeed}))}</option>`).join("")}</optgroup>` : "";
  const answer = await DialogV2.input({classes: ["wildpath", "themed", "theme-light"],
    window: {title: game.i18n.localize("WILDPATH.JOURNEY.Title")},
    content: `<p>${game.i18n.localize("WILDPATH.JOURNEY.Hint")}</p>${
      aboard ? `<p>${game.i18n.localize("WILDPATH.JOURNEY.VehicleHint")}</p>` : ""}
      ${row("pace", "WILDPATH.JOURNEY.PaceLabel", `<select id="wildpath-journey-pace" name="pace">${Object.keys(PACES).map(pace).join("")}${aboard}</select>`)}
      ${row("hours", "WILDPATH.JOURNEY.Hours", number("hours", 8, 'min="1" max="24"'))}
      ${row("already", "WILDPATH.JOURNEY.Already", number("already", travelled, 'min="0"'))}
      ${(game.settings?.get("wildpath", "travelSupplies") === true)
    ? row("supplies", "WILDPATH.JOURNEY.Supplies", '<input id="wildpath-journey-supplies" type="checkbox" name="supplies" checked>') : ""}
      ${optionRows(row)}`,
    render: keepOnScreen, rejectClose: false});
  if ( !answer?.pace || !(Number(answer.hours) > 0) ) return;
  const {encounter, ...options} = journeyOptions(answer);
  const names = list => list.map(actor => actor.name ?? actor).join(", ");
  // What the journey did besides its distance, each told only when it was asked for.
  const more = ({worn, foraged, unfed}) => [worn.length ? ["Worn", worn] : null,
    options.forage ? (foraged.length ? ["Foraged", foraged] : ["ForagedNone", []]) : null,
    unfed ? (unfed.length ? ["Unfed", unfed] : ["Fed", []]) : null].filter(Boolean)
    .map(([key, list]) => ` ${game.i18n.format(`WILDPATH.JOURNEY.${key}`, {names: names(list)})}`).join("");
  const encounters = async () => encounter && encounterRolls({...encounter, hours: Number(answer.hours),
    table: encounter.table ? await globalThis.fromUuid(encounter.table) : null});
  const vehicle = vehicles[String(answer.pace).split("vehicle:")[1]];
  if ( vehicle ) {
    const {miles, travelers, left, ...met} = await sail({vehicle, hours: Number(answer.hours), actors, ...options});
    await globalThis.ChatMessage?.create?.({content: escapeHTML(game.i18n.format("WILDPATH.JOURNEY.DoneAboard",
      {names: names(travelers), vehicle: vehicle.name, ...covered(miles, answer.hours)})
      + (left.length ? ` ${game.i18n.format("WILDPATH.JOURNEY.LeftBehind", {names: names(left)})}` : "") + more(met))});
    await encounters();
    return;
  }
  // Left as shown, each character keeps its own count, which may be lower.
  const already = [null, undefined, travelled].includes(answer.already) ? null : wholeHours(answer.already);
  const result = await travel({pace: answer.pace, hours: Number(answer.hours), actors, already, ...options});
  await globalThis.ChatMessage?.create?.({content: escapeHTML(game.i18n.format("WILDPATH.JOURNEY.Done", {...covered(result.miles, answer.hours),
    pace: game.i18n.localize(`WILDPATH.JOURNEY.${answer.pace}`)}) + (result.exhausted.length
    ? ` ${game.i18n.format("WILDPATH.JOURNEY.Exhausted", {names: [...new Set(result.exhausted)].join(", ")})}` : "") + more(result))});
  await encounters();
}

export function registerJourney() {
  gmTool({name: "journey", title: "WILDPATH.JOURNEY.Title", icon: "fa-solid fa-route", run: () => askAndTravel()});
}
