import {COMPANION_KINDS} from "../adapters/foundry-v14-companions.mjs";
import {groupSlug} from "../helpers/rule-builder.mjs";
import {noticeText} from "../helpers/gm-notice.mjs";
import {companionLimitOf, takingProblems} from "../adapters/foundry-v14-companion-limits.mjs";
import {partyMembers} from "./party-rest.mjs";

interface Creature {
  uuid: string; name: string; system?: {companion?: {controllers?: string[]; kind?: string}};
  flags?: {wildpath?: {controlLink?: string | null}}; update(data: Record<string, unknown>): Promise<unknown>;
  setCompanion(options: {controllers: string[]; kind: string}): Promise<{ok: boolean} | undefined>;
}
interface Globals {
  foundry: {applications: {api: {DialogV2: {input(options: Record<string, unknown>): Promise<Record<string, unknown> | null>}}}; utils: {escapeHTML(text: string): string}};
  game: {actors: Iterable<unknown>; user: {isGM: boolean}; i18n: {localize(key: string): string; format(key: string, data: Record<string, unknown>): string}};
  fromUuidSync(uuid: string, options: {strict: boolean}): {name?: string} | null;
  ui?: {notifications?: {warn(text: string): void}};
}
const globals = globalThis as unknown as Globals;

/** The creatures controlling `creature`, those that still exist. */
export const controllersOf = (creature: Creature) => (creature.system?.companion?.controllers ?? [])
  .flatMap(uuid => { const name = globals.fromUuidSync(uuid, {strict: false})?.name; return name ? [{uuid, name}] : []; });

/**
 * The GM chooses which player characters control `creature`, and as what (companions.md): their players own it and use its
 * Actions. A controller it already has is listed too, so a summon's caster can be taken off.
 */
export async function askCompanion(creature: Creature): Promise<void> {
  const {game: {actors, user, i18n}, foundry: {applications: {api: {DialogV2}}, utils: {escapeHTML}}} = globals;
  if ( !user.isGM ) return;
  const now = controllersOf(creature);
  const choices = new Map([...now, ...(partyMembers(actors as never) as unknown as Creature[])].map(entry => [entry.uuid, entry.name]));
  const boxes = [...choices].map(([uuid, name], index) => `<label class="checkbox"><input type="checkbox" name="controller.${index}"${
    now.some(entry => entry.uuid === uuid) ? " checked" : ""}> ${escapeHTML(name)}</label>`).join("");
  const kinds = COMPANION_KINDS.map(kind => `<option value="${kind}"${(creature.system?.companion?.kind === kind) ? " selected" : ""}>${
    i18n.localize(`WILDPATH.COMPANION.Kind.${kind}`)}</option>`).join("");
  // What each character with a limit on companions has used of it (CompanionLimit).
  const limits = [...choices].flatMap(([uuid, name]) => {
    const budget = companionLimitOf(globals.fromUuidSync(uuid, {strict: false}));
    return budget ? [`<p class="hint">${escapeHTML(i18n.format("WILDPATH.COMPANION.Limit.Now", {name, used: budget.used, limit: budget.limit}))}</p>`] : [];
  }).join("");
  const link = creature.flags?.wildpath?.controlLink ?? "";
  const answer = await DialogV2.input({classes: ["wildpath", "themed", "theme-light"], rejectClose: false,
    window: {title: i18n.format("WILDPATH.COMPANION.Title", {name: creature.name})},
    content: `<p>${i18n.localize("WILDPATH.COMPANION.Hint")}</p>
      <fieldset><legend>${i18n.localize("WILDPATH.COMPANION.Controllers")}</legend>${boxes || i18n.localize("WILDPATH.COMPANION.NoCharacters")}${limits}</fieldset>
      <div class="form-group"><label for="wildpath-companion-kind">${i18n.localize("WILDPATH.COMPANION.As")}</label>
        <div class="form-fields"><select name="kind" id="wildpath-companion-kind">${kinds}</select></div></div>
      <div class="form-group"><label for="wildpath-companion-link">${i18n.localize("WILDPATH.COMPANION.Link")}</label>
        <div class="form-fields"><input type="text" name="link" id="wildpath-companion-link" value="${escapeHTML(link)}"></div>
        <p class="hint">${i18n.localize("WILDPATH.COMPANION.LinkHint")}</p></div>`});
  if ( !answer ) return;
  const kind = String(answer.kind), controllers = [...choices.keys()].filter((_uuid, index) => answer[`controller.${index}`] === true);
  // The GM may go over a limit, and is told.
  const had = (creature.system?.companion?.kind === "summon") ? [] : now.map(entry => entry.uuid);
  const problems = (kind === "summon") ? [] : controllers.filter(uuid => !had.includes(uuid)).flatMap(uuid => {
    const master = globals.fromUuidSync(uuid, {strict: false});
    return master ? takingProblems(master, creature) : [];
  });
  if ( problems.length ) globals.ui?.notifications?.warn(noticeText(i18n.format("WILDPATH.COMPANION.Limit.Over", {problems: problems.join(" ")})));
  await creature.setCompanion({kind, controllers});
  const linked = groupSlug(answer.link ?? link);
  if ( linked !== link ) await creature.update({"flags.wildpath.controlLink": linked || null});
}
