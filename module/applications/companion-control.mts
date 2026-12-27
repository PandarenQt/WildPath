import {COMPANION_KINDS} from "../adapters/foundry-v14-companions.mjs";
import {partyMembers} from "./party-rest.mjs";

interface Creature {
  uuid: string; name: string; system?: {companion?: {controllers?: string[]; kind?: string}};
  setCompanion(options: {controllers: string[]; kind: string}): Promise<{ok: boolean} | undefined>;
}
interface Globals {
  foundry: {applications: {api: {DialogV2: {input(options: Record<string, unknown>): Promise<Record<string, unknown> | null>}}}; utils: {escapeHTML(text: string): string}};
  game: {actors: Iterable<unknown>; user: {isGM: boolean}; i18n: {localize(key: string): string; format(key: string, data: Record<string, unknown>): string}};
  fromUuidSync(uuid: string, options: {strict: boolean}): {name?: string} | null;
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
  const answer = await DialogV2.input({classes: ["wildpath", "themed", "theme-light"], rejectClose: false,
    window: {title: i18n.format("WILDPATH.COMPANION.Title", {name: creature.name})},
    content: `<p>${i18n.localize("WILDPATH.COMPANION.Hint")}</p>
      <fieldset><legend>${i18n.localize("WILDPATH.COMPANION.Controllers")}</legend>${boxes || i18n.localize("WILDPATH.COMPANION.NoCharacters")}</fieldset>
      <div class="form-group"><label for="wildpath-companion-kind">${i18n.localize("WILDPATH.COMPANION.As")}</label>
        <div class="form-fields"><select name="kind" id="wildpath-companion-kind">${kinds}</select></div></div>`});
  if ( !answer ) return;
  await creature.setCompanion({kind: String(answer.kind), controllers: [...choices.keys()].filter((_uuid, index) => answer[`controller.${index}`] === true)});
}
