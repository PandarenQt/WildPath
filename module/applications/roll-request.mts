/**
 * The GM asks for a check or save (batch 14, 2026-12-27): one public card with a Roll button for each creature asked,
 * pressed by its owner, and its total once rolled. The roll is a sheet roll (`Actor#rollTest`) whose card names the
 * request (`flags.wildpath.rollTest.request`), so Heroic Inspiration, Portent and test offers work on it as on any other;
 * the active GM writes each such card's total on the request, a changed roll's in its place.
 *
 * The DC is never on the public card: with one, the GMs also get a card of their own, saying who succeeds. A creature no
 * player owns is listed for GMs only, so a hidden one is not named, and a roll its player whispered shows no total.
 *
 * A group check (2026-12-29), all of it optional: each creature picks one of several `tests` for each of its rolls
 * (`rounds`), or helps, adding `help` to the other rolls of that round. The GMs' card judges them each alone, by half of
 * them, by their average, or as successes counted against failures (`group`), and offers the active GM the Action of the
 * `outcomes` row reached, on those who failed, those who succeeded or all. It is a button, not run at once: Heroic
 * Inspiration or another change to the last roll comes after it. The Action resolves as the GM's damage does (gm-damage.mts).
 */
import {creatureToken} from "../adapters/foundry-v14-creature-tokens.mjs";
import {noticeText} from "../helpers/gm-notice.mjs";
import {passivePerception} from "../helpers/breakdowns.mjs";
import {partyMembers} from "./party-rest.mjs";
import {gmTool, keepOnScreen} from "./gm-tool.mjs";

type Data = Record<string, any>;
/** What is asked: one of a skill check, an ability check or a save. */
export interface RequestedTest {skill?: string; ability?: string; save?: string}
export interface RequestEntry {id: string; actorUuid: string; name: string; player: boolean}
/** `failed`: it fails whatever it rolled (a Paralyzed creature's Agility save). `test`: what it rolled, of several offered. */
export interface RequestResult {total?: number | null; succeeded?: boolean; failed?: boolean; hidden?: boolean; helped?: boolean; test?: RequestedTest}
/** How a group is judged: at least half of its rolls succeed, their average meets the DC, or `successes` come before `failures`. */
export interface GroupCheck {mode: "majority" | "average" | "running"; successes?: number; failures?: number}
/**
 * The Action (`uuid`, an Item's; none: nothing happens) of a result of at least `min`, on those `to` names. The result is the
 * average of a one-round average check, the successes of a running one, else the rounds the group succeeded in, or for
 * creatures judged alone each one's own successes. The highest row reached counts.
 */
export interface RequestOutcome {min: number; uuid?: string | null; name?: string; to: "failed" | "succeeded" | "all"}
/**
 * `flags.wildpath.rollRequest`, and with a `dc` (`rollRequestDc`, on the GMs' card) the request it judges. A creature's first
 * roll is under its entry's id in `results`, its later ones under `<id>-2` and so on. `done`: a running count is decided.
 */
export interface RollRequestCard {test: RequestedTest; tests?: RequestedTest[]; entries: RequestEntry[]; results?: Record<string, RequestResult>;
  rounds?: number; help?: number; done?: boolean; dc?: number; requestId?: string; group?: GroupCheck; outcomes?: RequestOutcome[]; applied?: Record<string, boolean>}

const globals = () => globalThis as unknown as Data;
const KINDS = ["skill", "save", "ability"] as const;
const GROUP_MODES = ["each", "majority", "average", "running"] as const;
const OUTCOME_ROWS = 4;
const MOST_ROUNDS = 10;

/** Rolls and outcomes under way on this client (`<message>:<entry>`): a card redrawn meanwhile keeps their buttons disabled. */
const rolling = new Set<string>();

const sameTest = (a: Data | undefined, b: Data | undefined) => KINDS.every(kind => (a?.[kind] ?? null) === (b?.[kind] ?? null));
const testsOf = (card: RollRequestCard) => card.tests?.length ? card.tests : [card.test];
const roundsOf = (card: RollRequestCard) => card.rounds ?? 1;
const resultKey = (id: string, round: number) => (round > 1) ? `${id}-${round}` : id;
/** The request a roll's card names, `<message>` or for a later round `<message>:<round>`. */
function requested(message: Data): {messageId: string; round: number} {
  const [messageId = "", round = "1"] = String((message.flags?.wildpath?.rollTest ?? message.flags?.wildpath?.rollHelp)?.request ?? "").split(":");
  return {messageId, round: Number(round)};
}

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

/** What the rolls on `card` come to so far. `success` is the group's, null when each creature is judged alone. */
export function judgeRequest(card: RollRequestCard) {
  const {group, dc=0, help=0} = card;
  const rounds = roundsOf(card);
  const creatures = card.entries.map(({id}) => ({id, rolled: 0, succeeded: 0}));
  let [given, won, average] = [0, 0, 0];
  for ( let round = 1; round <= rounds; round++ ) {
    const results = card.entries.map(({id}) => card.results?.[resultKey(id, round)]);
    given += results.filter(Boolean).length;
    const bonus = help * results.filter(result => result?.helped).length;
    const totals: number[] = [];
    let succeeded = 0;
    results.forEach((result, index) => {
      const outcome = outcomeOf(result, dc - bonus);
      if ( outcome === null ) return;
      const creature = creatures[index]!;
      creature.rolled++;
      if ( outcome ) { creature.succeeded++; succeeded++; }
      // One its rules decide counts as a total that does so too.
      const total = (Number(result!.total) || 0) + bonus;
      totals.push(result!.succeeded ? Math.max(total, dc) : result!.failed ? Math.min(total, dc - 1) : total);
    });
    if ( !totals.length ) continue;
    average = Math.floor(totals.reduce((sum, total) => sum + total, 0) / totals.length);
    if ( (group?.mode === "average") ? (average >= dc) : (succeeded * 2 >= totals.length) ) won++;
  }
  const successes = creatures.reduce((sum, each) => sum + each.succeeded, 0);
  const failures = creatures.reduce((sum, each) => sum + each.rolled - each.succeeded, 0);
  const running = group?.mode === "running";
  const over = running && ((successes >= (group.successes ?? 1)) || (failures >= (group.failures ?? 1)));
  const value = running ? successes : ((group?.mode === "average") && (rounds === 1)) ? average : won;
  return {creatures: creatures.map(each => ({...each, success: each.rolled ? (each.succeeded * 2 >= each.rolled) : null})),
    complete: over || (given >= card.entries.length * rounds), over, value, successes, failures,
    success: !group ? null : running ? (successes >= (group.successes ?? 1)) : (won * 2 >= rounds)};
}

/** The Actions the rolls on `card` call for, each with the entries it is for: none until every roll is in. */
export function outcomesDue(card: RollRequestCard): Array<{index: number; outcome: RequestOutcome; ids: string[]}> {
  const {creatures, complete, value} = judgeRequest(card);
  const rows = card.outcomes ?? [];
  if ( !complete || !rows.length ) return [];
  const reached = (result: number) => rows.reduce<RequestOutcome | null>((best, row) =>
    ((row.min <= result) && (!best || (row.min > best.min))) ? row : best, null);
  return rows.map((outcome, index) => ({index, outcome, ids: creatures.filter(each =>
    (card.group || each.rolled) && (reached(card.group ? value : each.succeeded) === outcome)
      && ((outcome.to === "all") || (each.success === (outcome.to === "succeeded")))).map(each => each.id)}))
    .filter(({outcome, ids}) => outcome.uuid && ids.length);
}

/** The entry and result a roll's card gives request `card`, or null: another test, a creature not asked, or rolled already. */
export function resultFrom(message: Data, card: RollRequestCard): {id: string; result: RequestResult} | null {
  const {rollTest: rolled, rollHelp} = message.flags?.wildpath ?? {};
  const entry = card.entries.find(each => each.actorUuid === (rolled ?? rollHelp)?.actorUuid);
  const {round} = requested(message);
  if ( !entry || !Number.isInteger(round) || (round < 1) || (round > roundsOf(card)) ) return null;
  const id = resultKey(entry.id, round);
  // The first roll counts; after it, only what changed that roll (a reroll, a foretelling, an added die).
  const earlier = card.results?.[id];
  if ( rolled?.rerolled ? earlier?.helped : (earlier || card.done) ) return null;
  if ( !rolled ) return card.help ? {id, result: {helped: true}} : null;
  const test = testsOf(card).find(each => sameTest(each, rolled));
  if ( !test ) return null;
  const hidden = Boolean(message.blind || message.whisper?.length);
  const which = card.tests?.length ? {test} : {};
  if ( rolled.succeeded || (rolled.forced === "automatic-success") ) return {id, result: {succeeded: true, hidden, ...which}};
  return Number.isFinite(rolled.total) ? {id, result: {total: rolled.total, hidden, ...which,
    ...((rolled.forced === "automatic-failure") ? {failed: true} : {})}} : null;
}

/** The roll being recorded: the next waits for it, so each is judged with all before it (a running count ends on the first to decide it). */
let recording: Promise<unknown> = Promise.resolve();

/** The active GM writes a requested roll's total (or that its creature helps) on its request, and on the GMs' card with the DC. */
export function recordResult(message: Data, game: Data): Promise<boolean> {
  const recorded = recording.then(() => writeResult(message, game));
  recording = recorded.catch(() => null);
  return recorded;
}

async function writeResult(message: Data, game: Data): Promise<boolean> {
  const {messageId: requestId} = requested(message);
  if ( !requestId || (game.users?.activeGM?.id !== game.user?.id) ) return false;
  const request = game.messages?.get(requestId);
  const card = request?.flags?.wildpath?.rollRequest as RollRequestCard | undefined;
  const found = (card && request.author?.isGM) ? resultFrom(message, card) : null;
  const {actorUuid, rerolled, request: asked} = message.flags.wildpath.rollTest ?? message.flags.wildpath.rollHelp;
  // An ally's reroll (Bountiful Luck) is rolled by the ally, whom the GM let use it on the roll it changes (test-offer-card).
  const allowed = () => globals().fromUuidSync(actorUuid)?.testUserPermission?.(message.author, "OWNER")
    || (rerolled && (game.messages.contents ?? []).some((each: Data) => {
      const earlier = each.flags?.wildpath?.rollTest;
      return (earlier?.request === asked) && (earlier.actorUuid === actorUuid) && earlier.rerolledBy && (earlier.rerolledBy === message.author?.id);
    }));
  if ( !found || !allowed() ) return false;
  const {id, result} = found;
  const judged = (game.messages.contents ?? []).findLast((each: Data) => each.flags?.wildpath?.rollRequestDc?.requestId === request.id);
  const judging = judged?.flags.wildpath.rollRequestDc as RollRequestCard | undefined;
  // A running count that is decided asks for no more rolls, unless a change to one opens it again.
  const done = (judging?.group?.mode === "running")
    ? {"flags.wildpath.rollRequest.done": judgeRequest({...judging, results: {...judging.results, [id]: result}}).over} : {};
  await request.update({[`flags.wildpath.rollRequest.results.${id}`]: result.hidden ? {hidden: true} : result, ...done});
  await judged?.update({[`flags.wildpath.rollRequestDc.results.${id}`]: result});
  return true;
}

/**
 * Post the request for `creatures` (`{actor, name}`): the public card, and with a `dc` the GMs' own, which alone says how the
 * group is judged and what follows. A running count gives each creature as many rolls as could decide it.
 */
export async function requestRolls({test, tests=[], dc=null, creatures, rounds=1, help=0, group=null, outcomes=[]}: {test: RequestedTest;
  tests?: RequestedTest[]; dc?: number | null; creatures: Array<{actor: Data; name: string}>; rounds?: number; help?: number;
  group?: GroupCheck | null; outcomes?: RequestOutcome[]}) {
  const {ChatMessage, foundry, game} = globals();
  const unique = new Map(creatures.map(each => [each.actor.uuid, each]));
  const entries: RequestEntry[] = [...unique.values()].map(({actor, name}, index) =>
    ({id: `r${index}`, actorUuid: actor.uuid, name, player: Boolean(actor.hasPlayerOwner)}));
  if ( !entries.length ) return null;
  const line = (key: string, data: Data = {}) => `<p>${foundry.utils.escapeHTML(game.i18n.format(key, data))}</p>`;
  const each = (group?.mode === "running") ? (group.successes ?? 1) + (group.failures ?? 1) - 1 : rounds;
  const offered = [test, ...tests.filter(other => !sameTest(other, test))];
  const card = {test, entries, ...((offered.length > 1) ? {tests: offered} : {}), ...((each > 1) ? {rounds: each} : {}), ...(help ? {help} : {})};
  const label = offered.map(testLabel).join(", ");
  const rules = [(group?.mode === "running") ? line("WILDPATH.ROLLREQUEST.CardRunning") : (each > 1) ? line("WILDPATH.ROLLREQUEST.CardRounds", {rounds: each}) : "",
    help ? line("WILDPATH.ROLLREQUEST.CardHelp", {bonus: help}) : ""].join("");
  // A GM's roll mode never hides the request itself from those asked.
  const message = await ChatMessage.create({content: line((offered.length > 1) ? "WILDPATH.ROLLREQUEST.CardChoice" : "WILDPATH.ROLLREQUEST.Card", {test: label}) + rules,
    flags: {wildpath: {rollRequest: card}}}, {messageMode: "public"});
  if ( message && dc ) await ChatMessage.create({content: line("WILDPATH.ROLLREQUEST.GmCard", {test: label, dc}),
    flags: {wildpath: {rollRequestDc: {...card, dc, requestId: message.id, ...(group ? {group} : {}), ...(outcomes.length ? {outcomes} : {})}}}}, {messageMode: "gm"});
  return message;
}

/**
 * Run the Action of `outcomes` row `index` on the GMs' card `message`, once, on the creatures it is for. The card is marked
 * first, and `rolling` holds it until the mark is written, so a second press does nothing; where nothing could run, the mark goes again.
 */
export async function applyOutcome(message: Data, index: number, game: Data): Promise<boolean> {
  const card = message.flags?.wildpath?.rollRequestDc as RollRequestCard | undefined;
  const due = card ? outcomesDue(card).find(each => each.index === index) : null;
  const key = `${message.id}:o${index}`;
  if ( !due || rolling.has(key) || card!.applied?.[`o${index}`] || (game.users?.activeGM?.id !== game.user?.id) ) return false;
  const {fromUuidSync, ui} = globals();
  const chosen = card!.entries.filter(entry => due.ids.includes(entry.id))
    .map(entry => ({entry, token: creatureToken(fromUuidSync(entry.actorUuid), game as never) as Data | null}));
  const mark = (applied: boolean) => message.update({[`flags.wildpath.rollRequestDc.applied.o${index}`]: applied});
  const warn = (key: string, data: Data) => ui?.notifications?.warn(noticeText(game.i18n.format(`WILDPATH.ROLLREQUEST.${key}`, data)));
  rolling.add(key);
  try { await mark(true); }
  finally { rolling.delete(key); }
  const tokenUuids = chosen.flatMap(({token}) => token ? [token.uuid] : []);
  const result = tokenUuids.length ? await game.wildpath?.dealDamage?.({actionUuid: due.outcome.uuid, tokenUuids}) : null;
  const without = chosen.filter(({token}) => !token).map(({entry}) => entry.name);
  if ( without.length ) warn("NoToken", {names: without.join(", ")});
  if ( result?.ok ) return true;
  if ( tokenUuids.length ) warn("BadAction", {name: due.outcome.name ?? ""});
  await mark(false);
  return false;
}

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
  const chatButton = (label: string, press: () => Promise<unknown>, disabled = false) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "wildpath-chat-button";
    button.textContent = label;
    button.disabled = disabled;
    button.addEventListener("click", press);
    return button;
  };
  const tests = testsOf(card);
  const rounds = roundsOf(card);
  for ( const entry of card.entries.filter(each => each.player || game.user.isGM) ) {
    const actor = rollRequest ? globals().fromUuidSync(entry.actorUuid) : null;
    for ( let round = 1; round <= rounds; round++ ) {
      const row = document.createElement("li");
      const result = card.results?.[resultKey(entry.id, round)];
      if ( !result && card.done ) break;
      if ( !result && actor?.isOwner ) {
        const request = (round > 1) ? `${message.id}:${round}` : message.id;
        const key = `${message.id}:${resultKey(entry.id, round)}`;
        const select = (tests.length > 1) ? document.createElement("select") : null;
        tests.forEach((test, index) => {
          if ( !select ) return;
          const option = document.createElement("option");
          option.value = String(index);
          option.textContent = testLabel(test);
          select.append(option);
        });
        select?.setAttribute("aria-label", format("Choose", {name: entry.name}));
        const buttons: Data[] = [];
        // Rolled or helped once, whichever is pressed first; closed unrolled, it may be pressed again. A given one's row
        // comes with the active GM's write. A creature only GMs are shown helps unannounced.
        const give = (run: () => Promise<unknown>) => async () => {
          if ( rolling.has(key) ) return;
          rolling.add(key);
          for ( const each of buttons ) each.disabled = true;
          let given = null;
          try { given = await run(); }
          finally {
            rolling.delete(key);
            if ( !given ) for ( const each of buttons ) each.disabled = false;
          }
        };
        buttons.push(chatButton(format("Roll", {name: entry.name}),
          give(() => actor.rollTest({...tests[Number(select?.value) || 0], request})), rolling.has(key)));
        if ( card.help ) buttons.push(chatButton(format("Help", {name: entry.name}), give(() => globals().ChatMessage.create({
          content: `<p>${globals().foundry.utils.escapeHTML(format("Helps", {name: entry.name}))}</p>`,
          flags: {wildpath: {rollHelp: {actorUuid: entry.actorUuid, request}}}}, {messageMode: entry.player ? "public" : "gm"})), rolling.has(key)));
        if ( select ) row.append(select);
        for ( const button of buttons ) row.append(button);
      } else {
        const helpers = card.help ? card.entries.filter(each => card.results?.[resultKey(each.id, round)]?.helped).length : 0;
        const bonus = helpers * (card.help ?? 0);
        const outcome = card.dc ? outcomeOf(result, card.dc - bonus) : null;
        const total = `${result?.total}${bonus ? ` + ${bonus}` : ""}`;
        const value = result?.helped ? format("Helped") : result?.succeeded ? format("Succeeded")
          : (result?.total != null) ? (result.test ? format("WithTest", {total, test: testLabel(result.test)}) : total)
          : format(result ? "Rolled" : "Waiting");
        row.textContent = (outcome === null) ? format("Row", {name: entry.name, value})
          : format(outcome ? "RowSuccess" : "RowFailure", {name: entry.name, value});
      }
      list.append(row);
      // One roll is asked for at a time.
      if ( !result ) break;
    }
  }
  box.append(list);
  if ( !card.dc ) return;
  const judged = judgeRequest(card);
  const tally = document.createElement("p");
  const so = card.group ? format(`Result.${((card.group.mode === "average") && (rounds > 1)) ? "majority" : card.group.mode}`, {value: judged.value, rounds, successes: judged.successes, failures: judged.failures}) : "";
  tally.textContent = !card.group ? format("Tally", {count: judged.creatures.filter(each => each.success).length, total: card.entries.length})
    : judged.complete ? format(judged.success ? "GroupSuccess" : "GroupFailure", {result: so}) : so;
  box.append(tally);
  if ( game.users?.activeGM?.id !== game.user.id ) return;
  for ( const {index, outcome, ids} of outcomesDue(card) ) {
    const names = card.entries.filter(entry => ids.includes(entry.id)).map(entry => entry.name).join(", ");
    box.append(chatButton(format("Apply", {name: outcome.name ?? "", names}), () => applyOutcome(message, index, game),
      Boolean(card.applied?.[`o${index}`])));
  }
}

const wholeNumber = (value: unknown, least: number, most: number) => Math.min(Math.max(Math.floor(Number(value) || 0), least), most);
const testFrom = (value: unknown): RequestedTest => { const [kind, key] = String(value).split(":"); return {[kind!]: key}; };

/**
 * What the dialog's `answer` asks for, or `{problem}`: the key of what is wrong with it. Only a DC judges rolls, so a group,
 * a helper's bonus and an outcome need one. `resolve` finds an outcome's Item, which must hold an Action.
 */
export async function requestFromAnswer(answer: Data, resolve: (uuid: string) => Promise<Data | null> | Data | null): Promise<Data> {
  const dc = Math.floor(Number(answer.dc)) || null;
  const mode = GROUP_MODES.find(each => each === answer.group) ?? "each";
  const help = wholeNumber(answer.help, 0, MOST_ROUNDS);
  const count = (key: string) => wholeNumber(answer[key], 1, MOST_ROUNDS);
  const outcomes: RequestOutcome[] = [];
  for ( let row = 0; row < OUTCOME_ROWS; row++ ) {
    const uuid = answer[`action${row}`] || null;
    const min = answer[`min${row}`];
    if ( !uuid && ((min === "") || (min == null)) ) continue;
    const item = uuid ? await resolve(String(uuid)) : null;
    if ( uuid && !item?.system?.getActionDefinition?.()?.ok ) return {problem: "NotAnAction"};
    const to = (["failed", "succeeded"] as const).find(each => each === answer[`to${row}`]) ?? "all";
    outcomes.push({min: Math.floor(Number(min) || 0), to, ...(uuid ? {uuid: String(uuid), name: String(item?.name ?? "")} : {})});
  }
  if ( !dc && ((mode !== "each") || help || outcomes.length) ) return {problem: "NeedsDC"};
  return {test: testFrom(answer.test), tests: [answer.tests ?? []].flat().filter(Boolean).map(testFrom), dc, rounds: count("rounds"), help,
    group: (mode === "each") ? null : {mode, ...((mode === "running") ? {successes: count("successes"), failures: count("failures")} : {})}, outcomes};
}

/** Ask the GM what to roll and against which DC: the targeted or selected Tokens' creatures, else the party. */
async function askForRolls() {
  const {game, canvas, ui, CONFIG, fromUuid, foundry: {applications: {api: {DialogV2}}, utils: {escapeHTML}}} = globals();
  const targeted = [...(game.user.targets ?? [])];
  const tokens = (targeted.length ? targeted : canvas?.tokens?.controlled ?? []).map((token: Data) => token.document).filter((token: Data) => token?.actor);
  const creatures = tokens.length ? tokens.map((token: Data) => ({actor: token.actor, name: token.name}))
    : (partyMembers(game.actors ?? []) as Data[]).map(actor => ({actor, name: actor.name}));
  if ( !creatures.length ) return void ui.notifications.warn(game.i18n.localize("WILDPATH.ROLLREQUEST.NoOne"));
  const text = (key: string) => escapeHTML(game.i18n.localize(`WILDPATH.ROLLREQUEST.${key}`));
  const {SKILLS, ABILITIES} = CONFIG.WILDPATH;
  const group = (label: string, kind: string, entries: Data, chosen: unknown[]) => `<optgroup label="${text(label)}">${Object.entries(entries).map(([key, entry]) =>
    `<option value="${kind}:${key}"${chosen.includes(`${kind}:${key}`) ? " selected" : ""}>${escapeHTML(game.i18n.localize((entry as Data).label))}</option>`).join("")}</optgroup>`;
  const tests = (chosen: unknown[]) => `${group("Skills", "skill", SKILLS, chosen)}${group("Saves", "save", ABILITIES, chosen)}${group("Abilities", "ability", ABILITIES, chosen)}`;
  // What each notices without a roll: a vehicle notices nothing itself.
  const scores = creatures.filter((each: Data) => each.actor.type !== "vehicle").map((each: Data) => `${each.name} ${passivePerception(each.actor)}`).join(", ");
  const row = (label: string, name: string, field: (attributes: string) => string, hint = "") => `<div class="form-group"><label for="wildpath-roll-request-${name}">${text(label)}</label>
    <div class="form-fields">${field(`id="wildpath-roll-request-${name}" name="${name}"`)}</div>${hint ? `<p class="hint">${text(hint)}</p>` : ""}</div>`;
  const options = (prefix: string, values: readonly string[], chosen: unknown) => values.map(value =>
    `<option value="${value}"${value === chosen ? " selected" : ""}>${text(`${prefix}.${value}`)}</option>`).join("");
  const number = (last: Data, name: string, first: number | string, min: number) => (attributes: string) =>
    `<input type="number" ${attributes} value="${escapeHTML(String(last[name] ?? first))}" min="${min}" step="1">`;
  const form = (last: Data, open: boolean) => `<p>${escapeHTML(game.i18n.format("WILDPATH.ROLLREQUEST.From", {names: creatures.map((each: Data) => each.name).join(", ")}))}</p>${
        scores ? `<p>${escapeHTML(game.i18n.format("WILDPATH.ROLLREQUEST.Passive", {scores}))}</p>` : ""}
      ${row("Test", "test", at => `<select ${at}>${tests([last.test ?? "skill:perception"])}</select>`)}
      ${row("DC", "dc", number(last, "dc", "", 1), "DCHint")}
      <details${open ? " open" : ""}><summary>${text("More")}</summary>
      ${row("Tests", "tests", at => `<multi-select ${at}>${tests([last.tests ?? []].flat())}</multi-select>`, "TestsHint")}
      ${row("Rounds", "rounds", number(last, "rounds", 1, 1))}
      ${row("HelpBonus", "help", number(last, "help", 0, 0), "HelpBonusHint")}
      ${row("Group", "group", at => `<select ${at}>${options("Mode", GROUP_MODES, last.group ?? "each")}</select>`)}
      ${row("Successes", "successes", number(last, "successes", 6, 1), "RunningHint")}
      ${row("Failures", "failures", number(last, "failures", 3, 1))}
      <fieldset><legend>${text("Outcomes")}</legend><p class="hint">${text("OutcomesHint")}</p>
      ${Array.from({length: OUTCOME_ROWS}, (_, index) => `${row("Min", `min${index}`, number(last, `min${index}`, "", 0))}
        ${row("Action", `action${index}`, at => `<document-tags ${at} type="Item" single value="${escapeHTML(String(last[`action${index}`] ?? ""))}"></document-tags>`)}
        ${row("To", `to${index}`, at => `<select ${at}>${options("Who", ["failed", "succeeded", "all"], last[`to${index}`] ?? "failed")}</select>`)}`).join("<hr>")}</fieldset></details>`;
  let last: Data = {};
  for ( let open = false; ; open = true ) {
    const answer = await DialogV2.input({classes: ["wildpath", "themed", "theme-light"], window: {title: game.i18n.localize("WILDPATH.ROLLREQUEST.Title")},
      content: form(last, open), ok: {label: game.i18n.localize("WILDPATH.ROLLREQUEST.Ask")}, render: keepOnScreen, rejectClose: false});
    if ( !answer?.test ) return;
    last = answer;
    const {problem, ...request} = await requestFromAnswer(answer, fromUuid);
    if ( !problem ) return void await requestRolls({...request, creatures} as Parameters<typeof requestRolls>[0]);
    ui.notifications.warn(game.i18n.localize(`WILDPATH.ROLLREQUEST.${problem}`));
  }
}

/** The tool among the Token controls (a GM's), the card's rows, and the active GM's record of each roll. Called at `init`. */
export function registerRollRequests() {
  const {Hooks, console} = globals();
  gmTool({name: "rollRequest", title: "WILDPATH.ROLLREQUEST.Title", icon: "fa-solid fa-dice-d20", run: askForRolls});
  Hooks?.on?.("renderChatMessageHTML", onRender);
  Hooks?.on?.("createChatMessage", (message: Data) => void recordResult(message, globals().game)
    .catch(error => console.warn("Wild Path | A requested roll could not be recorded", error)));
}
