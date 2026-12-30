/**
 * Party rest (2026-10-21): a GM tool among the Token controls that rests every player character at once, a Short Rest
 * (1 hour) or a Long Rest (8 hours), and moves the world's time on by that much, so what lasts hours runs out. Each
 * creature rests by its own rules (`Actor#rest`: 2024, a rest at 0 Hit Points gives no benefit); its player spends
 * its Hit Dice from its sheet (Spend Hit Dice, which does not rest again). At the end of a Long Rest, before slots come
 * back, its player may cast with those left (rest-casting). With the world setting `campSupplies` a Long Rest uses supplies
 * too, and without enough of them it is a partial one (`Actor#rest` `partial`). An interrupted rest is the GM's call: resting again, or not at all.
 */
import {playerOf} from "../adapters/foundry-v14-automation-dispatcher.mjs";
import {actionBarContext} from "../helpers/action-bar-context.mjs";
import {isUsingAction} from "../helpers/actions-in-use.mjs";
import {restTags} from "../helpers/combat.mjs";
import {rolledTargets} from "../helpers/forced-movement.mjs";
import {noticeText} from "../helpers/gm-notice.mjs";
import {partyMembers} from "../helpers/related-creatures.mjs";
import {campMeal} from "../helpers/supplies.mjs";
import {normalizeTargetRef} from "../helpers/target-contexts.mjs";
import {format, gmTool, localize} from "./gm-tool.mjs";

export const REST_CASTING_QUERY = "wildpath.restCasting";
/** The active GM's answer once everything it runs as world time moves on is done (foundry-multiplayer-runtime.mjs). */
export const TIME_WORK_QUERY = "wildpath.timeWork";
const HOURS = Object.freeze({shortRest: 1, longRest: 8});

export {partyMembers};

const LONG = "longRest";
const usersOf = () => [...(globalThis.game?.users?.values?.() ?? [])];
const lines = names => names.map(name => `<li>${globalThis.foundry.utils.escapeHTML(name)}</li>`).join("");
const wait = config => globalThis.foundry.applications.api.DialogV2.wait({classes: ["wildpath", "themed", "theme-light"], position: {width: 400, top: 90},
  rejectClose: false, ...config});

/* -------------------------------------------- */
/*  A Long Rest held open                        */
/* -------------------------------------------- */

const isDead = actor => Boolean(actor.statuses?.has?.("dead"));

/** The creatures whose Long Rest this client holds open; other clients read them from its user's `flags.wildpath.resting`. */
const resting = new Set();

/** Those of `actors` in no Long Rest held open, here or on a connected user's client; the user is told of the others. */
export function freeToRest(actors) {
  const held = new Set([...resting, ...usersOf().filter(user => user.active && !user.isSelf).flatMap(user => user.flags?.wildpath?.resting ?? [])]);
  const names = actors.filter(actor => held.has(actor.uuid)).map(actor => actor.name).join(", ");
  if ( names ) globalThis.ui.notifications.warn(noticeText(format("WILDPATH.REST.Held", {names})));
  return actors.filter(actor => !held.has(actor.uuid));
}

/** Runs `run` with the Long Rest of `actors` held open, so none of them starts another meanwhile. */
async function holding(actors, run) {
  // Only the lock other clients read: a rest goes on without it.
  const tell = () => globalThis.game?.user?.setFlag?.("wildpath", "resting", [...resting])
    ?.catch?.(error => console.warn("Wild Path | Who is resting could not be shared", error));
  for ( const {uuid} of actors ) resting.add(uuid);
  try {
    if ( actors.length ) await tell();
    return await run();
  } finally {
    for ( const {uuid} of actors ) resting.delete(uuid);
    if ( actors.length ) await tell();
  }
}

/** The spell slots a creature has left that a Long Rest gives back. */
const slotsLeft = actor => (actor.system?.pools ?? []).filter(pool => String(pool.id).startsWith("spell-slot.") && (pool.value > 0)
  && [LONG, "shortRest"].includes(pool.recovery));

/** Whether a creature has slots left and a leveled spell it can cast with one now (a reaction waits for its trigger). */
export function canCastBeforeRecovery(actor) {
  if ( !slotsLeft(actor).length ) return false;
  const paid = view => [view.spends, ...(view.slots ?? []).map(slot => slot.spends)].some(spends => spends.includes("spell-slot."));
  return actionBarContext({actor}).groups.some(({id, actions}) => /^spell-[1-9]$/u.test(id) && actions.some(view => view.enabled && paid(view)));
}

/**
 * A creature as its rest comes to its end, before it may cast with its old slots: what came to it after this is not the
 * rest's to end (Actor#rest `before`), so each effect is kept with when it was last written: cast again, it is the same one.
 * One knocked out wakes first, and its old Temporary Hit Points go, or a spell giving fewer would give none.
 */
async function beforeCasting(actor) {
  await globalThis.game?.wildpath?.dying?.restHours?.(actor, 0);
  if ( actor.system?.resources?.health?.temp ) await actor.update({"system.resources.health.temp": 0});
  return {effects: new Map([...(actor.effects ?? [])].map(effect => [effect.id, effect._stats?.modifiedTime]))};
}

/** The casting windows open on this client: what closes each, by its creature's uuid. */
const casting = new Map();

/**
 * The window that holds a creature's Long Rest open while its user casts, from the sheet or the action bar, with the slots
 * left. Closing it finishes the rest too. A spell still being cast, aimed or configured keeps it open once, as its slot would
 * be spent after the rest gave it back. False when it was closed from elsewhere (`casting`).
 */
async function castingWindow(actor) {
  const {Hooks, ui, game} = globalThis;
  let dialog = null, over = false, warned = false;
  const draw = () => {
    const slots = slotsLeft(actor).map(pool => `${pool.label}: ${pool.value} / ${pool.max}`);
    const list = dialog?.element?.querySelector?.("ul");
    if ( list ) list.innerHTML = lines(slots.length ? slots : [localize("WILDPATH.REST.CastNone")]);
  };
  casting.set(actor.uuid, () => { over = true; void dialog?.close(); });
  const hook = Hooks.on("updateActor", updated => { if ( updated.uuid === actor.uuid ) draw(); });
  try {
    for ( ;; ) {
      // Beside the map's middle, the sheet and the action bar; each further creature's window lower, so none hides another.
      await wait({window: {title: format("WILDPATH.REST.LongRestTitle", {name: actor.name})},
        position: {width: 340, left: 110, top: 90 + (40 * [...casting.keys()].indexOf(actor.uuid))},
        content: `<p>${localize("WILDPATH.REST.CastHint")}</p><ul role="status"></ul>`,
        buttons: [{action: "finish", label: localize("WILDPATH.REST.CastFinish")}],
        render: (_event, shown) => { dialog = shown; if ( over ) void shown.close(); else draw(); }});
      if ( over || warned || !(isUsingAction(actor) || game.wildpath?.multiplayer?.coordinator?.isActing?.(actor)) ) return !over;
      warned = true;
      ui.notifications.warn(noticeText(format("WILDPATH.REST.CastRunning", {name: actor.name})));
    }
  } finally {
    Hooks.off("updateActor", hook);
    casting.delete(actor.uuid);
  }
}

/** The connected player who answers for a creature: the one whose character it is, else one who owns it; none: undefined. */
const restingPlayer = actor => usersOf().find(user => user.active && !user.isGM && (user.character?.id === actor.id)
  && actor.testUserPermission(user, "OWNER")) ?? usersOf().find(user => user.id === playerOf(globalThis.game, actor));

/** The players a Party Rest on this client waits for: `{waiting: Map<uuid, {actor, user}>, done(uuid)}`; null without one. */
let party = null;

/**
 * Asks the players of `actors`, all at once, to cast with the slots left, and waits until each has finished or left. The GM
 * sees who is waited for, and may finish without them.
 */
async function castingWindows(actors) {
  const {Hooks} = globalThis;
  const waiting = new Map(actors.filter(canCastBeforeRecovery).map(actor => [actor.uuid, {actor, user: restingPlayer(actor)}]).filter(([, {user}]) => user));
  if ( !waiting.size ) return;
  let dialog = null;
  const draw = () => {
    if ( !waiting.size ) return void dialog?.close();
    const list = dialog?.element?.querySelector?.("ul");
    if ( list ) list.innerHTML = lines([...waiting.values()].map(({actor, user}) => format("WILDPATH.REST.WaitingFor", {name: actor.name, user: user.name})));
  };
  const done = uuid => { if ( waiting.delete(uuid) ) draw(); };
  party = {waiting, done};
  // One who disconnects or reloads has lost the window.
  const hook = Hooks.on("userConnected", (user, connected) => {
    if ( !connected ) for ( const [uuid, entry] of waiting ) if ( entry.user.id === user.id ) done(uuid);
  });
  try {
    for ( const [actorUuid, {user}] of waiting ) user.query(REST_CASTING_QUERY, {actorUuid}).then(answer => { if ( !answer?.ok ) done(actorUuid); }, () => done(actorUuid));
    await wait({window: {title: localize("WILDPATH.REST.Party")}, content: `<p>${localize("WILDPATH.REST.WaitingHint")}</p><ul role="status"></ul>`,
      buttons: [{action: "finish", label: localize("WILDPATH.REST.WaitingFinish")}],
      render: (_event, shown) => { dialog = shown; draw(); }});
  } finally {
    Hooks.off("userConnected", hook);
    party = null;
  }
  for ( const [actorUuid, {user}] of waiting ) user.query(REST_CASTING_QUERY, {actorUuid, done: true}).catch(() => {});
}

/** On a player's client: the window, and word to the GMs once it is finished; the one who waits may not be the one who opened it. */
async function castForParty(actor) {
  if ( !(await castingWindow(actor)) ) return;
  const answers = await Promise.all(usersOf().filter(user => user.active && user.isGM)
    .map(gm => gm.query(REST_CASTING_QUERY, {actorUuid: actor.uuid, done: true}).catch(() => null)));
  if ( !answers.some(answer => answer?.ok) ) globalThis.ui.notifications.warn(noticeText(format("WILDPATH.REST.CastUntold", {name: actor.name})));
}

/** `wildpath.restCasting {actorUuid, done}`: a GM opens a player's window or closes it (`done`); a player tells that GM it is done. */
function onRestCasting({actorUuid, done=false}={}, {user}={}) {
  const actor = globalThis.fromUuidSync(actorUuid);
  if ( globalThis.game.user.isGM ) {
    if ( !done || !user || (party?.waiting.get(actorUuid)?.user.id !== user.id) ) return {ok: false};
    party.done(actorUuid);
    return {ok: true};
  }
  if ( !user?.isGM || !actor?.isOwner ) return {ok: false};
  if ( done ) casting.get(actorUuid)?.();
  // Answered at once: the player may take longer than a query lives. A window still open from a GM who reloaded serves.
  else if ( !casting.has(actorUuid) ) void castForParty(actor);
  return {ok: true};
}

/** How long the active GM's client may take over the hours that passed, or an effect that ran out to go. */
const TIME_WORK_TIMEOUT_MS = 60_000;

/** Waits until what the world's time moving on started has run on the active GM's client, and what ran out on `actors` is gone. */
async function timeSettled(actors) {
  const {Hooks, game} = globalThis;
  await game?.users?.activeGM?.query?.(TIME_WORK_QUERY, {}, {timeout: TIME_WORK_TIMEOUT_MS})
    .catch(error => console.warn("Wild Path | The rest goes on before what the hours started is done", error));
  // V14 deletes those itself, unawaited.
  const leaving = () => actors.some(actor => [...(actor.effects ?? [])].some(effect => effect.isExpiryTrackable
    && (effect.duration?.remaining <= 0) && effect.isExpiryEvent("updateWorldTime", {})));
  if ( leaving() ) await new Promise(resolve => {
    const finish = () => { clearTimeout(timer); Hooks.off("deleteActiveEffect", hook); resolve(); };
    const timer = setTimeout(finish, TIME_WORK_TIMEOUT_MS);
    const hook = Hooks.on("deleteActiveEffect", () => { if ( !leaving() ) finish(); });
  });
}

/* -------------------------------------------- */
/*  Resting                                      */
/* -------------------------------------------- */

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

/** The camp supplies each character needs for a Long Rest (a world setting, 0: none). */
const suppliesEach = () => Number(globalThis.game?.settings?.get?.("wildpath", "campSupplies")) || 0;

/** A Long Rest question's line on its camp supplies, as HTML: what `actors` need and have; "" when none are needed. */
export function campSuppliesText(actors) {
  const meal = campMeal(actors.filter(actor => !isDead(actor) && (actor.restBenefits?.(LONG) !== false)), suppliesEach(), actors);
  return meal ? `<p class="hint">${format(meal.left ? "WILDPATH.REST.Supplies" : "WILDPATH.REST.SuppliesShort", amounts(meal))}</p>` : "";
}
const amounts = ({need, have}) => ({need: Math.round(need), have: Math.floor(have + 1e-6)});

/** Uses the camp supplies of those who end a Long Rest, and tells the chat; whether there were too few (then none are used). */
async function eatAtCamp(sleepers, carriers=sleepers) {
  const meal = campMeal(sleepers, suppliesEach(), carriers);
  if ( !meal ) return false;
  for ( const [item, quantity] of meal.left ?? [] ) await item.update({"system.quantity": quantity});
  await tell(format(meal.left ? "WILDPATH.REST.SuppliesUsed" : "WILDPATH.REST.SuppliesShort", amounts(meal)), sleepers);
  return !meal.left;
}

/**
 * One creature's recovery (`Actor#rest`); a Long Rest also ends its day of travel (journey.mjs), and its end is kept.
 * False when a Forbid barred it.
 */
async function recover(kind, actor, options) {
  // Read before it: a rest that gave no benefit (at 0 Hit Points) changes nothing.
  const benefits = Boolean(options?.before) || (actor.restBenefits?.(kind) !== false);
  if ( (await actor.rest(kind, options)) === false ) return false;
  if ( (kind === LONG) && actor.flags?.wildpath?.travelled ) await actor.unsetFlag("wildpath", "travelled");
  if ( (kind === LONG) && benefits ) await actor.setFlag?.("wildpath", "longRestAt", Number(globalThis.game?.time?.worldTime) || 0);
  return true;
}

/**
 * One creature's rest from its sheet, which moves no clock. Before a Long Rest gives its slots back, whoever takes it may
 * cast with those left. False when a Forbid barred it, it died meanwhile, or `refused` then answers that it may rest no more
 * (a fight began).
 */
export async function restActor(kind, actor, {refused=() => false}={}) {
  if ( (kind !== LONG) || (actor.restBenefits?.(kind) === false) ) return recover(kind, actor);
  if ( actor.forbidsActivity?.(restTags(kind)) ) return false;
  if ( !canCastBeforeRecovery(actor) ) return recover(kind, actor, {partial: await eatAtCamp([actor])});
  return holding([actor], async () => {
    const before = await beforeCasting(actor);
    await castingWindow(actor);
    return (isDead(actor) || refused()) ? false : recover(kind, actor, {before, partial: await eatAtCamp([actor])});
  });
}

/**
 * Rest each of `actors` (`shortRest` or `longRest`) and move the world's time on; returns who rested: not one a Forbid
 * barred, nor one whose Long Rest is still held open. The world's clock counts the hours for a stable creature, so its
 * rest counts none. After a Short Rest's recovery the hour passes; a Long Rest's hours pass first, so that what its
 * creatures cast with their old slots, at its end, keeps its whole time.
 */
export async function restParty(kind, {actors: asked=partyMembers(globalThis.game?.actors ?? []), time=globalThis.game?.time}={}) {
  if ( !HOURS[kind] ) return [];
  const actors = freeToRest(asked);
  if ( asked.length && !actors.length ) return [];
  return holding((kind === LONG) ? actors : [], async () => {
    const rested = new Set();
    const sleeping = [];
    for ( const actor of actors ) {
      // Judged before the hours pass, which may wake a stable creature.
      if ( (kind !== LONG) || (actor.restBenefits?.(kind) === false) ) {
        if ( await recover(kind, actor, {hours: 0}) ) rested.add(actor);
      }
      else if ( !actor.forbidsActivity?.(restTags(kind)) ) sleeping.push(actor);
    }
    await time?.advance?.(HOURS[kind] * 3600);
    if ( sleeping.length ) {
      await timeSettled(sleeping);
      // The hours may have killed one (a contagion's Exhaustion).
      const alive = sleeping.filter(actor => !isDead(actor));
      const before = new Map();
      for ( const actor of alive ) before.set(actor, await beforeCasting(actor));
      await castingWindows(alive);
      const waking = alive.filter(actor => !isDead(actor));
      const partial = await eatAtCamp(waking, actors);
      for ( const actor of waking ) if ( await recover(kind, actor, {hours: 0, before: before.get(actor), partial}) ) rested.add(actor);
    }
    return actors.filter(actor => rested.has(actor));
  });
}

/** Say in the chat who rested, one alone as its speaker; of creatures no player owns, only the GMs read it. */
export async function announceRest(kind, actors, key="WILDPATH.REST.PartyRested") {
  await tell(globalThis.game.i18n.format(key,
    {rest: localize(kind === "longRest" ? "WILDPATH.REST.Long" : "WILDPATH.REST.Short"), names: actors.map(actor => actor.name).join(", ")}), actors);
}

async function tell(text, actors) {
  const ChatMessage = globalThis.ChatMessage;
  await ChatMessage?.create?.({...((actors.length === 1) ? {speaker: ChatMessage.getSpeaker({actor: actors[0]})} : {}),
    content: globalThis.foundry.utils.escapeHTML(text),
  whisper: actors.some(actor => actor.hasPlayerOwner) ? [] : ChatMessage.getWhisperRecipients("GM").map(user => user.id)});
}

/**
 * After an Action that gives a rest's benefits (`rest`), on the active GM: each creature it acts on (rolledTargets) gets
 * back what recovers (Actor#rest `granted`), but not the pools that paid for the Action. It is no rest taken: no hours pass,
 * and it is not the day's Long Rest.
 */
export async function grantRests({options, state}, {game=globalThis.game, fromUuid=globalThis.fromUuid}={}) {
  const definition = state?.actionDefinition;
  if ( !definition?.rest || !game?.user?.id || (game.users?.activeGM?.id !== game.user.id) ) return [];
  // A target on the Scene is its Token's uuid, and may stand here twice as its Actor's.
  const targets = new Set();
  for ( const target of rolledTargets(state, definition) ) {
    const document = await fromUuid(String(normalizeTargetRef(target ?? {}).uuid ?? target?.actorRef ?? ""));
    targets.add(document?.actor ?? document);
  }
  const paid = (state.mutationPlans ?? []).filter(plan => plan?.type === "resourcePayment");
  const rested = [];
  for ( const actor of targets ) {
    const spent = paid.filter(plan => (plan.payerRef ?? options?.actor?.uuid ?? state.source?.actorRef) === actor?.uuid)
      .flatMap(({plan}) => (plan?.payments ?? []).map(({resourceId}) => resourceId));
    if ( actor?.restBenefits?.(definition.rest, {limited: false}) && await actor.rest(definition.rest, {granted: spent}) ) rested.push(actor);
  }
  // Told apart: a creature no player owns is named to the GMs alone, whoever else it helped.
  for ( const owned of [true, false] ) {
    const told = rested.filter(actor => Boolean(actor.hasPlayerOwner) === owned);
    if ( told.length ) await announceRest(definition.rest, told, "WILDPATH.REST.Granted");
  }
  return rested;
}

/** Ask the GM which rest, then take it, and say so in the chat. */
async function askAndRest() {
  const DialogV2 = globalThis.foundry?.applications?.api?.DialogV2;
  const kind = await DialogV2?.wait?.({classes: ["wildpath", "themed", "theme-light"], position: {width: 400},
    window: {title: localize("WILDPATH.REST.Party")}, content: `<p>${localize("WILDPATH.REST.PartyHint")}</p>${earlyRestText(partyMembers(globalThis.game.actors))}${campSuppliesText(partyMembers(globalThis.game.actors))}`,
    buttons: [{action: "shortRest", label: localize("WILDPATH.REST.Short")}, {action: "longRest", label: localize("WILDPATH.REST.Long")},
      {action: "cancel", label: localize("Cancel")}]});
  if ( !HOURS[kind] ) return;
  const rested = await restParty(kind);
  // Each barred creature already warned; with none rested there is no one to name.
  if ( rested.length ) await announceRest(kind, rested);
}

/** A Long Rest this user's page held open as it reloaded: who may not have recovered, told once. */
function tellCutRest() {
  const {game, ui} = globalThis;
  const cut = game?.user?.flags?.wildpath?.resting ?? [];
  if ( !cut.length ) return;
  const names = cut.map(uuid => globalThis.fromUuidSync(uuid)?.name).filter(Boolean).join(", ");
  if ( names ) ui.notifications.warn(noticeText(format("WILDPATH.REST.Cut", {names})), {permanent: true});
  void game.user.setFlag("wildpath", "resting", []);
}

/** The Party Rest tool, and the windows for casting at a Long Rest's end. Called at `init`. */
export function registerPartyRest() {
  const queries = globalThis.CONFIG?.queries;
  if ( queries ) queries[REST_CASTING_QUERY] = onRestCasting;
  globalThis.Hooks?.on?.("ready", tellCutRest);
  gmTool({name: "partyRest", title: "WILDPATH.REST.Party", icon: "fa-solid fa-campground", run: askAndRest});
}
