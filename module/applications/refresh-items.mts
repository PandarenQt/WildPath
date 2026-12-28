import {addParts, refreshItems, removeItems, staleItems} from "../adapters/foundry-v14-pack-refresh.mjs";
import type {MissingPart, StaleItem} from "../adapters/foundry-v14-pack-refresh.mjs";
import {noticeText} from "../helpers/gm-notice.mjs";

type Data = Record<string, any>;
interface AppInstance {readonly element?: HTMLElement | null; render(options?: Data): Promise<unknown>; close(): Promise<unknown>}
type AppClass = new (options?: Data) => AppInstance;
const globals = globalThis as unknown as {foundry: {applications: {api: {ApplicationV2: AppClass; HandlebarsApplicationMixin(base: AppClass): AppClass;
  DialogV2: {confirm(options: Data): Promise<boolean | null>}}};
  data: {operators: {ForcedReplacement: {create(value: unknown): unknown}}}}; game: Data; ui: Data; Item: Data;
  fromUuid(uuid: string): Promise<Data | null>};
const {ApplicationV2, HandlebarsApplicationMixin} = globals.foundry.applications.api;

const partKey = ({actor, source, grantedBy}: MissingPart) => [actor.uuid, source.uuid, grantedBy].join(" ");

/**
 * Plan 4.2: the GM's "Refresh items from compendiums" (a settings menu). It lists the world's Items whose compendium
 * copy changed (a converter fix) and what each would take, and refreshes the checked ones; and those whose
 * compendium copy a rebuild removed, of which it deletes the checked ones on the GM's confirmed word. New parts of a
 * creature's stat block, spells and items have a button of their own.
 */
export class WildPathRefreshItems extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    // Foundry leaves Tab to a focused button only inside a form.
    tag: "form",
    id: "wildpath-refresh-items",
    classes: ["wildpath", "refresh-items", "themed", "theme-light"],
    window: {title: "WILDPATH.REFRESH.Title", resizable: true},
    position: {width: 520, height: 480},
    actions: {refresh: WildPathRefreshItems.#onRefresh, remove: WildPathRefreshItems.#onRemove,
      add: WildPathRefreshItems.#onAdd}
  };

  static PARTS = {body: {template: "systems/wildpath/templates/apps/refresh-items.hbs"}};

  #stale: StaleItem[] = [];
  #removed: Data[] = [];
  #missing: MissingPart[] = [];

  async _prepareContext() {
    const found = await staleItems(globals.game, uuid => globals.fromUuid(uuid));
    // A redraw keeps the boxes the GM cleared, by document: the places in the list shift.
    const cleared = new Set([...this.#boxes("refresh", this.#stale, ":not(:checked)").map(({item}) => item.uuid),
      ...this.#boxes("remove", this.#removed, ":not(:checked)").map(item => item.uuid),
      ...this.#boxes("add", this.#missing, ":not(:checked)").map(partKey)]);
    ({stale: this.#stale, removed: this.#removed, missing: this.#missing} = found);
    const {i18n} = globals.game;
    return {entries: this.#stale.map(({item, changes}) => ({name: item.name, checked: !cleared.has(item.uuid),
      owner: item.parent?.name ?? null, parts: changes.type ? i18n.format("WILDPATH.REFRESH.Retyped", {type: i18n.localize(`TYPES.Item.${changes.type}`)}) : [...Object.keys(changes.system), ...Object.keys(changes.flags).map(key => `flags.${key}`)].join(", ")})),
    removed: this.#removed.map(item => ({name: item.name, checked: !cleared.has(item.uuid), owner: item.parent?.name ?? null})),
    missing: this.#missing.map(part => ({name: part.source.name, checked: !cleared.has(partKey(part)), owner: part.actor.name})),
    upToDate: !this.#stale.length && !this.#removed.length && !this.#missing.length};
  }

  /** Those of `entries` whose checkbox (`name`, its value the place in the list) is in `state`; none before the first draw. */
  #boxes<T>(name: string, entries: readonly T[], state=":checked"): T[] {
    return [...(this.element?.querySelectorAll<HTMLInputElement>(`input[name="${name}"]${state}`) ?? [])].map(input => entries[Number(input.value)]!);
  }

  static async #onRefresh(this: WildPathRefreshItems) {
    const {game, ui} = globals;
    const checked = this.#boxes("refresh", this.#stale);
    if ( !game.user?.isGM || !checked.length ) return;
    const {count, held} = await refreshItems(checked, {ForcedReplacement: globals.foundry.data.operators.ForcedReplacement,
      Item: globals.Item.implementation});
    ui.notifications?.info(game.i18n.format("WILDPATH.REFRESH.Done", {count}));
    for ( const {actor, label, by} of held ) ui.notifications?.warn(noticeText(game.i18n.format("WILDPATH.REFRESH.Held",
      {name: actor.name, pool: label, items: by.map(item => item.name).join(", ")})), {permanent: true});
    await this.render();
  }

  static async #onAdd(this: WildPathRefreshItems, _event: Event, button: HTMLButtonElement) {
    const {game, ui} = globals;
    const checked = this.#boxes("add", this.#missing);
    if ( !game.user?.isGM || !checked.length ) return;
    // A second click before the new list is drawn would add them twice; drawing it brings a new button, after a failure too.
    button.disabled = true;
    try {
      const count = await addParts(checked);
      ui.notifications?.info(game.i18n.format("WILDPATH.REFRESH.AddDone", {count}));
    } finally {
      await this.render();
    }
  }

  static async #onRemove(this: WildPathRefreshItems) {
    const {game, ui} = globals;
    const checked = this.#boxes("remove", this.#removed);
    if ( !game.user?.isGM || !checked.length ) return;
    const sure = await globals.foundry.applications.api.DialogV2.confirm({classes: ["wildpath", "themed", "theme-light"],
      window: {title: "WILDPATH.REFRESH.Title"}, rejectClose: false,
      content: `<p>${game.i18n.format("WILDPATH.REFRESH.RemoveConfirm", {count: checked.length})}</p>`});
    if ( !sure ) return;
    const count = await removeItems(checked, {Item: globals.Item.implementation});
    ui.notifications?.info(game.i18n.format("WILDPATH.REFRESH.RemoveDone", {count}));
    await this.render();
  }
}
