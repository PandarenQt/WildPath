/**
 * The GM asks for a check or save (batch 14, 2026-12-27): one public card with a Roll button for each creature asked,
 * pressed by its owner, and its total once rolled. The roll is a sheet roll (`Actor#rollTest`) whose card names the
 * request (`flags.wildpath.rollTest.request`), so Heroic Inspiration, Portent and test offers work on it as on any other;
 * the active GM writes each such card's total on the request, a changed roll's in its place.
 *
 * The DC is never on the public card: with one, the GMs also get a card of their own, saying who succeeds. A creature no
 * player owns is listed for GMs only, so a hidden one is not named, and a roll its player whispered shows no total.
 */
import {passivePerception} from "../helpers/breakdowns.mjs";
import {partyMembers} from "./party-rest.mjs";

type Data = Record<string, any>;
/** What is asked: one of a skill check, an ability check or a save. */
export interface RequestedTest {skill?: string; ability?: string; save?: string}
export interface RequestEntry {id: string; actorUuid: string; name: string; player: boolean}
/** `failed`: it fails whatever it rolled (a Paralyzed creature's Agility save). */
export interface RequestResult {total?: number | null; succeeded?: boolean; failed?: boolean; hidden?: boolean}
/** `flags.wildpath.rollRequest`, and with a `dc` (`rollRequestDc`, on the GMs' card) the request it judges. */
export interface RollRequestCard {test: RequestedTest; entries: RequestEntry[]; results?: Record<string, RequestResult>; dc?: number; requestId?: string}

const globals = () => globalThis as unknown as Data;
const KINDS = ["skill", "save", "ability"] as const;

/** "Perception (Wits) check", in the sheet's own words. */
function testLabel(test: RequestedTest): string {
  const {game: {i18n}, CONFIG: {WILDPATH: {SKILLS, ABILITIES}}} = globals();
  const ability = (key: string) => i18n.localize(ABILITIES[key]?.label ?? key);
  if ( test.save ) return i18n.format("WILDPATH.ROLL.Save", {ability: ability(test.save)});
  if ( test.skill ) return i18n.format("WILDPATH.ROLL.Skill", {skill: i18n.localize(SKILLS[test.skill]?.label ?? test.skill), ability: ability(SKILLS[test.skill]?.ability)});
  return i18n.format("WILDPATH.ROLL.Check", {ability: ability(test.ability ?? "")});
}

/** What a result means against `dc`: null while nothing is rolled. */
export function outcomeOf(result: RequestResult | undefined, dc: number): boolean | null {
  if ( !result || (!result.succeeded && (result.total == null)) ) return null;
  return Boolean(result.succeeded) || !result.failed && (Number(result.total) >= dc);
}

/** The entry and result a roll's card gives request `card`, or null: another test, a creature not asked, or rolled already. */
export function resultFrom(message: Data, card: RollRequestCard): {id: string; result: RequestResult} | null {
  const rolled = message.flags?.wildpath?.rollTest;
  const entry = card.entries.find(each => each.actorUuid === rolled?.actorUuid);
  if ( !entry || KINDS.some(kind => (card.test[kind] ?? null) !== (rolled[kind] ?? null)) ) return null;
  // The first roll counts; after it, only what changed that roll (a reroll, a foretelling, an added die).
  if ( card.results?.[entry.id] && !rolled.rerolled ) return null;
  const hidden = Boolean(message.blind || message.whisper?.length);
  if ( rolled.succeeded || (rolled.forced === "automatic-success") ) return {id: entry.id, result: {succeeded: true, hidden}};
  return Number.isFinite(rolled.total) ? {id: entry.id, result: {total: rolled.total, hidden,
    ...((rolled.forced === "automatic-failure") ? {failed: true} : {})}} : null;
}

/** The active GM writes a requested roll's total on its request, and on the GMs' card with the DC. */
export async function recordResult(message: Data, game: Data): Promise<boolean> {
  const requestId = message.flags?.wildpath?.rollTest?.request;
  if ( !requestId || (game.users?.activeGM?.id !== game.user?.id) ) return false;
  const request = game.messages?.get(String(requestId));
  const card = request?.flags?.wildpath?.rollRequest as RollRequestCard | undefined;
  const found = (card && request.author?.isGM) ? resultFrom(message, card) : null;
  const {actorUuid, rerolled} = message.flags.wildpath.rollTest;
  // An ally's reroll (Bountiful Luck) is rolled by the ally, whom the GM let use it on the roll it changes (test-offer-card).
  const allowed = () => globals().fromUuidSync(actorUuid)?.testUserPermission?.(message.author, "OWNER")
    || (rerolled && (game.messages.contents ?? []).some((each: Data) => {
      const earlier = each.flags?.wildpath?.rollTest;
      return (earlier?.request === requestId) && (earlier.actorUuid === actorUuid) && earlier.rerolledBy && (earlier.rerolledBy === message.author?.id);
    }));
  if ( !found || !allowed() ) return false;
  const {id, result} = found;
  await request.update({[`flags.wildpath.rollRequest.results.${id}`]: result.hidden ? {hidden: true} : result});
  const judged = (game.messages.contents ?? []).findLast((each: Data) => each.flags?.wildpath?.rollRequestDc?.requestId === request.id);
  await judged?.update({[`flags.wildpath.rollRequestDc.results.${id}`]: result});
  return true;
}

/** Post the request for `creatures` (`{actor, name}`): the public card, and with a `dc` the GMs' own. */
export async function requestRolls({test, dc=null, creatures}: {test: RequestedTest; dc?: number | null; creatures: Array<{actor: Data; name: string}>}) {
  const {ChatMessage, foundry, game} = globals();
  const unique = new Map(creatures.map(each => [each.actor.uuid, each]));
  const entries: RequestEntry[] = [...unique.values()].map(({actor, name}, index) =>
    ({id: `r${index}`, actorUuid: actor.uuid, name, player: Boolean(actor.hasPlayerOwner)}));
  if ( !entries.length ) return null;
  const line = (key: string, data: Data) => `<p>${foundry.utils.escapeHTML(game.i18n.format(key, data))}</p>`;
  const card = {test, entries};
  // A GM's roll mode never hides the request itself from those asked.
  const message = await ChatMessage.create({content: line("WILDPATH.ROLLREQUEST.Card", {test: testLabel(test)}),
    flags: {wildpath: {rollRequest: card}}}, {messageMode: "public"});
  if ( message && dc ) await ChatMessage.create({content: line("WILDPATH.ROLLREQUEST.GmCard", {test: testLabel(test), dc}),
    flags: {wildpath: {rollRequestDc: {...card, dc, requestId: message.id}}}}, {messageMode: "gm"});
  return message;
}

/** Rolls under way on this client (`<message>:<entry>`): a card redrawn meanwhile keeps their buttons disabled. */
const rolling = new Set<string>();

/** The card's rows: a creature's Roll button for its owner, else what it rolled or that it has not. */
export function onRender(message: Data, html: HTMLElement) {
  const {game, document} = globals();
  const {rollRequest, rollRequestDc} = message.flags?.wildpath ?? {};
  const card = (rollRequest ?? (game.user.isGM ? rollRequestDc : null)) as RollRequestCard | null;
  if ( !card || !message.author?.isGM ) return;
  const box = html.querySelector?.(".message-content") ?? html;
  const list = document.createElement("ul");
  list.className = "wildpath-roll-request";
  const format = (key: string, data: Data = {}) => game.i18n.format(`WILDPATH.ROLLREQUEST.${key}`, data);
  let succeeded = 0;
  for ( const entry of card.entries.filter(each => each.player || game.user.isGM) ) {
    const row = document.createElement("li");
    const result = card.results?.[entry.id];
    const outcome = card.dc ? outcomeOf(result, card.dc) : null;
    if ( outcome ) succeeded++;
    const actor = (rollRequest && !result) ? globals().fromUuidSync(entry.actorUuid) : null;
    if ( actor?.isOwner ) {
      const key = `${message.id}:${entry.id}`;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "wildpath-test-offer";
      button.textContent = format("Roll", {name: entry.name});
      button.disabled = rolling.has(key);
      button.addEventListener("click", async () => {
        if ( rolling.has(key) ) return;
        rolling.add(key);
        button.disabled = true;
        let rolled = null;
        try { rolled = await actor.rollTest({...card.test, request: message.id}); }
        finally {
          rolling.delete(key);
          // Closed unrolled: it may roll again. A rolled one's row comes with the active GM's write.
          if ( !rolled ) button.disabled = false;
        }
      });
      row.append(button);
    } else {
      const value = result?.succeeded ? format("Succeeded") : (result?.total != null) ? String(result.total)
        : format(result ? "Rolled" : "Waiting");
      row.textContent = (outcome === null) ? format("Row", {name: entry.name, value})
        : format(outcome ? "RowSuccess" : "RowFailure", {name: entry.name, value});
    }
    list.append(row);
  }
  box.append(list);
  if ( card.dc ) {
    const tally = document.createElement("p");
    tally.textContent = format("Tally", {count: succeeded, total: card.entries.length});
    box.append(tally);
  }
}

/** Ask the GM what to roll and against which DC: the targeted or selected Tokens' creatures, else the party. */
async function askForRolls() {
  const {game, canvas, ui, CONFIG, foundry: {applications: {api: {DialogV2}}, utils: {escapeHTML}}} = globals();
  const targeted = [...(game.user.targets ?? [])];
  const tokens = (targeted.length ? targeted : canvas?.tokens?.controlled ?? []).map((token: Data) => token.document).filter((token: Data) => token?.actor);
  const creatures = tokens.length ? tokens.map((token: Data) => ({actor: token.actor, name: token.name}))
    : (partyMembers(game.actors ?? []) as Data[]).map(actor => ({actor, name: actor.name}));
  if ( !creatures.length ) return void ui.notifications.warn(game.i18n.localize("WILDPATH.ROLLREQUEST.NoOne"));
  const text = (key: string) => escapeHTML(game.i18n.localize(`WILDPATH.ROLLREQUEST.${key}`));
  const {SKILLS, ABILITIES} = CONFIG.WILDPATH;
  const group = (label: string, kind: string, entries: Data) => `<optgroup label="${text(label)}">${Object.entries(entries).map(([key, entry]) =>
    `<option value="${kind}:${key}"${key === "perception" ? " selected" : ""}>${escapeHTML(game.i18n.localize((entry as Data).label))}</option>`).join("")}</optgroup>`;
  // What each notices without a roll: a vehicle notices nothing itself.
  const scores = creatures.filter((each: Data) => each.actor.type !== "vehicle").map((each: Data) => `${each.name} ${passivePerception(each.actor)}`).join(", ");
  const answer = await DialogV2.input({classes: ["wildpath", "themed", "theme-light"], window: {title: game.i18n.localize("WILDPATH.ROLLREQUEST.Title")},
    content: `<p>${escapeHTML(game.i18n.format("WILDPATH.ROLLREQUEST.From", {names: creatures.map((each: Data) => each.name).join(", ")}))}</p>${
        scores ? `<p>${escapeHTML(game.i18n.format("WILDPATH.ROLLREQUEST.Passive", {scores}))}</p>` : ""}
      <div class="form-group"><label for="wildpath-roll-request-test">${text("Test")}</label><div class="form-fields"><select id="wildpath-roll-request-test" name="test">${
        group("Skills", "skill", SKILLS)}${group("Saves", "save", ABILITIES)}${group("Abilities", "ability", ABILITIES)}</select></div></div>
      <div class="form-group"><label for="wildpath-roll-request-dc">${text("DC")}</label><div class="form-fields"><input id="wildpath-roll-request-dc" type="number" name="dc" min="1" step="1"></div>
        <p class="hint">${text("DCHint")}</p></div>`,
    ok: {label: game.i18n.localize("WILDPATH.ROLLREQUEST.Ask")}, rejectClose: false});
  if ( !answer?.test ) return;
  const [kind, key] = String(answer.test).split(":");
  await requestRolls({test: {[kind!]: key}, dc: Math.floor(Number(answer.dc)) || null, creatures});
}

/** The tool among the Token controls (a GM's), the card's rows, and the active GM's record of each roll. Called at `init`. */
export function registerRollRequests() {
  const {Hooks, console} = globals();
  Hooks?.on?.("getSceneControlButtons", (controls: Data) => {
    const tools = controls?.tokens?.tools;
    if ( !tools || !globals().game?.user?.isGM ) return;
    tools.rollRequest = {name: "rollRequest", title: "WILDPATH.ROLLREQUEST.Title", icon: "fa-solid fa-dice-d20", button: true,
      order: Object.keys(tools).length + 1, onChange: () => void askForRolls()};
  });
  Hooks?.on?.("renderChatMessageHTML", onRender);
  Hooks?.on?.("createChatMessage", (message: Data) => void recordResult(message, globals().game)
    .catch(error => console.warn("Wild Path | A requested roll could not be recorded", error)));
}
