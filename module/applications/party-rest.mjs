/**
 * Party rest (2026-10-21): a GM tool among the Token controls that rests every player character at once, a Short Rest
 * (1 hour) or a Long Rest (8 hours), and moves the world's time on by that much, so what lasts hours runs out. Each
 * creature rests by its own rules (`Actor#rest`: 2024, a rest at 0 Hit Points gives no benefit); its player spends
 * its Hit Dice from its sheet (Spend Hit Dice, which does not rest again). An interrupted rest is the GM's call: resting again, or not at all.
 */

const HOURS = Object.freeze({shortRest: 1, longRest: 8});
const localize = key => globalThis.game?.i18n?.localize?.(key) ?? key;

/**
 * The characters a player owns: the party (resting, encounter budgets and XP, Bastion turns, crafting, Heroic Inspiration
 * payers). A summoned creature is never one, a copy of a character included (Q137 (f)).
 */
export function partyMembers(actors=[]) {
  return [...actors].filter(actor => (actor?.type === "character") && actor.hasPlayerOwner && (actor.system?.companion?.kind !== "summon"));
}

/**
 * One creature's rest (`Actor#rest`, with its `options`); a Long Rest also ends its day of travel (journey.mjs). False when
 * a Forbid barred it.
 */
export async function restActor(kind, actor, options) {
  if ( (await actor.rest(kind, options)) === false ) return false;
  if ( (kind === "longRest") && actor.flags?.wildpath?.travelled ) await actor.unsetFlag("wildpath", "travelled");
  return true;
}

/**
 * Rest each of `actors` (`shortRest` or `longRest`), then move the world's time on; returns who rested: not one a Forbid
 * barred (`Actor#rest` false).
 */
export async function restParty(kind, {actors=partyMembers(globalThis.game?.actors ?? []), time=globalThis.game?.time}={}) {
  if ( !HOURS[kind] ) return [];
  const rested = [];
  // The world's clock below counts these hours for a stable creature, so its rest counts none.
  for ( const actor of actors ) if ( await restActor(kind, actor, {hours: 0}) ) rested.push(actor);
  await time?.advance?.(HOURS[kind] * 3600);
  return rested;
}

/** Say in the chat who rested; of creatures no player owns, only the GMs read it. */
export async function announceRest(kind, actors) {
  const ChatMessage = globalThis.ChatMessage;
  await ChatMessage?.create?.({content: globalThis.game.i18n.format("WILDPATH.REST.PartyRested",
    {rest: localize(kind === "longRest" ? "WILDPATH.REST.Long" : "WILDPATH.REST.Short"), names: actors.map(actor => actor.name).join(", ")}),
  whisper: actors.some(actor => actor.hasPlayerOwner) ? [] : ChatMessage.getWhisperRecipients("GM").map(user => user.id)});
}

/** Ask the GM which rest, then take it, and say so in the chat. */
async function askAndRest() {
  const DialogV2 = globalThis.foundry?.applications?.api?.DialogV2;
  const kind = await DialogV2?.wait?.({classes: ["wildpath", "themed", "theme-light"], position: {width: 400},
    window: {title: localize("WILDPATH.REST.Party")}, content: `<p>${localize("WILDPATH.REST.PartyHint")}</p>`,
    buttons: [{action: "shortRest", label: localize("WILDPATH.REST.Short")}, {action: "longRest", label: localize("WILDPATH.REST.Long")},
      {action: "cancel", label: localize("Cancel")}]});
  if ( !HOURS[kind] ) return;
  const rested = await restParty(kind);
  // Each barred creature already warned; with none rested there is no one to name.
  if ( rested.length ) await announceRest(kind, rested);
}

export function registerPartyRest() {
  globalThis.Hooks?.on?.("getSceneControlButtons", controls => {
    const tokens = controls?.tokens;
    if ( !tokens?.tools || !globalThis.game?.user?.isGM ) return;
    tokens.tools.partyRest = {name: "partyRest", title: "WILDPATH.REST.Party", icon: "fa-solid fa-campground", button: true,
      order: Object.keys(tokens.tools).length + 1, onChange: () => void askAndRest()};
  });
}
