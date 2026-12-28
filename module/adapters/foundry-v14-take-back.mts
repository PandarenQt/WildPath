/**
 * Take back the newest Action (B11): on the active GM's client, what a completed Action committed is kept in memory
 * until another one commits or the page reloads. Taking it back gives back its payment, Hit Points, Temporary Hit Points
 * and death saves, and undoes the conditions and effects it gave or ended, on every creature it wrote to. The Actions it
 * started (a Trigger's, a drawn ray, a push's impact) and the reactions to it are part of it. It is refused once any of
 * that has changed since. Lasting areas, summons, ended concentration, moves, forms and Items stay, and are listed.
 *
 * Numbers go back by each operation's own rollback; effects by a snapshot from before the first commit, as the follow-ups
 * (Dead, Unconscious) change them outside the transaction.
 */

import {collectionContents} from "../helpers/collections.mjs";
import {gmNotice} from "../helpers/gm-notice.mjs";
import {rollbackOperations} from "../resolvers/resolution-transaction-resolver.mjs";

type Data = Record<string, unknown>;
interface TakeBackEffect {id: string; toObject(): Data; delete(operation?: Data): Promise<unknown>; update(data: Data, operation?: Data): Promise<unknown>}
interface TakeBackActor {uuid: string; name?: string; effects?: Iterable<TakeBackEffect>; toObject(source?: boolean): Data;
  update(data: Data, operation?: Data): Promise<unknown>;
  createEmbeddedDocuments(type: string, data: Data[], operation?: Data): Promise<unknown>;
  setFlag(scope: string, key: string, value: unknown): Promise<unknown>; unsetFlag(scope: string, key: string): Promise<unknown>}
interface Operation {type?: string; actor?: TakeBackActor | null; updates?: Data; mutationPlan?: {conditionId?: string; levels?: number} | null}
interface Before {actor: TakeBackActor; source: Data; effects: Data[]}
interface ResolutionRecord {resolutionId: string; intentId?: string | null; state?: {status?: string} | null; followingUp?: boolean; held?: boolean}
/** What the transaction is about to write: its operations, and the creatures as they are now. */
interface Pending {operations: readonly Operation[]; before: Map<string, Before>}
/** `records`: each resolution that is part of it, with the creatures it wrote to. */
interface Group {root: string; name: string; records: Map<ResolutionRecord, Set<string>>; operations: Operation[]; before: Map<string, Before>;
  after: Map<string, string>; given: Set<string>; removed: Set<string>; left: Set<LeftPart>}
type LeftPart = "area" | "summon" | "concentration" | "moved" | "form" | "items" | "effects";
interface Card {id: string; flags?: {wildpath?: {resolutionId?: string; takenBack?: LeftPart[]}}; update(data: Data): Promise<unknown>}

const HEALTH = "system.resources.health.value";
const DEATH_SAVES = "system.deathSaves";
/** What the steps after an Action note on its creature, which would refuse or change using it again this turn. */
const TURN_NOTES = ["slotSpellTurn", "attackTurn", "drawnTurn", "magicTurn", "quickenedTurn", "onceUsed", "damageTaken", "stableSince"];
const UNDO = Object.freeze({wildpath: {rollback: true}});
/** A deletion that is no ending: its `effect.ended` Triggers don't run. */
const NOT_ENDED = Object.freeze({wildpath: {ended: false, rollback: true}});
const FINISHED = new Set(["completed", "failed", "cancelled"]);

const at = (source: unknown, path: string) => path.split(".").reduce<unknown>((value, key) => (value as Data | undefined)?.[key], source);
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const flagsOf = (effect: Data) => (at(effect, "flags.wildpath") ?? {}) as {concentrationMarker?: boolean;
  conditionEffect?: {conditionId?: string; concentration?: unknown}};
const conditionOf = (effect: Data) => String((effect.type === "condition") ? at(effect, "system.type") : flagsOf(effect).conditionEffect?.conditionId ?? "");
const withoutStats = ({_stats, ...effect}: Data) => effect;
const effectsOf = (actor: TakeBackActor) => (collectionContents(actor.effects ?? []) as TakeBackEffect[]).map(effect => withoutStats(effect.toObject()));
const isRunning = (record: ResolutionRecord) => !FINISHED.has(String(record.state?.status)) || Boolean(record.followingUp || record.held);

/** What an Action does outside its transaction, which taking it back leaves as it is. */
export function leftInPlace(state: Data, options: Data = {}): LeftPart[] {
  const definition = (at(state, "configuration.effectiveDefinition") ?? state.actionDefinition ?? {}) as Data;
  const input = (state.input ?? {}) as Data;
  const checks = (at(state, "results.concentrationResolution") ?? {}) as {startedLost?: boolean; checks?: {breakEvents?: unknown[]}};
  const some = (value: unknown) => Boolean((value as unknown[] | undefined)?.length);
  const parts: Record<Exclude<LeftPart, "effects">, unknown> = {
    area: at(definition, "area.persistence"),
    summon: definition.summon,
    concentration: some(options.endsConcentration) || checks.startedLost || some(checks.checks?.breakEvents) || at(definition, "ends.concentration"),
    moved: definition.push || definition.teleport || definition.swap || definition.fall || input.riderPush || input.riderTeleport || input.riderSwap,
    form: definition.transform,
    items: definition.scroll || definition.grantItems || some(at(state, "results.itemOutcomes"))
      || (definition.ammunition && (at(options, "actor.type") === "character"))
  };
  return (Object.keys(parts) as Array<keyof typeof parts>).filter(part => parts[part]);
}

export function createTakeBack({isActiveGM, records, fromUuidSync=uuid => (globalThis as {fromUuidSync?(uuid: string): unknown}).fromUuidSync?.(uuid),
  notice=gmNotice}: {
  isActiveGM(): boolean;
  /** The coordinator's records. */
  records(): Iterable<ResolutionRecord>;
  fromUuidSync?: (uuid: string) => unknown;
  notice?: (key: string, data?: Data, details?: unknown) => unknown;
}) {
  let latest: Group | null = null;
  // The roots that committed before another Action did: one that commits again can no longer be undone whole.
  const committed = new WeakMap<ResolutionRecord, Set<string>>();

  /** Its own conditions, and the effects this Action gave or ended. */
  const concerns = (group: Group, effect: Data) => (effect.type === "condition") || group.given.has(conditionOf(effect));

  /** What of a creature must not have changed since. */
  function fingerprint(group: Group, actor: TakeBackActor) {
    const source = actor.toObject(true);
    const paths = new Set([HEALTH, DEATH_SAVES, ...group.operations.filter(operation => operation.actor?.uuid === actor.uuid)
      .flatMap(operation => Object.keys(operation.updates ?? {}))]);
    return JSON.stringify([[...paths].map(path => [path, at(source, path) ?? null]), effectsOf(actor).filter(effect => concerns(group, effect))]);
  }

  /** Before a transaction writes: the creatures it is about to write to. */
  function prepare(operations: readonly Operation[]): Pending | null {
    if ( !isActiveGM() ) return null;
    const before = new Map<string, Before>();
    for ( const {actor} of operations ) {
      if ( actor?.uuid && !before.has(actor.uuid) ) before.set(actor.uuid, {actor, source: actor.toObject(true), effects: effectsOf(actor)});
    }
    return {operations, before};
  }

  /** The transaction committed: it joins the newest Action when it is part of it, else it is the newest itself. */
  function commit(pending: Pending | null, {record, root, state, options={}}: {record: ResolutionRecord; root: string; state: Data; options?: Data}) {
    if ( !pending ) return;
    const operations = pending.operations.filter(operation => Object.keys(operation.updates ?? {}).length || operation.mutationPlan?.conditionId);
    if ( !operations.length ) return;
    const own = committed.get(record) ?? new Set<string>();
    committed.set(record, own);
    // An Action the authority started: a follow-up of the newest one while that is still finishing, or named after it.
    const {root: newest=null, records: parts=new Map<ResolutionRecord, Set<string>>()} = latest ?? {};
    const finishing = [...parts.keys()].some(part => part.followingUp || part.held || ((part.resolutionId === newest) && isRunning(part)));
    const joins = (root === newest) || (!record.intentId && newest && (root.includes(newest) || finishing));
    if ( own.has(root) && !joins ) {
      latest = null;
      return;
    }
    if ( !joins || !latest ) {
      latest = {root, name: String(at(state, "actionDefinition.label") ?? at(options, "action.name") ?? ""), records: new Map(),
        operations: [], before: new Map(), after: new Map(), given: new Set(), removed: new Set(), left: new Set()};
      withdrawButtons(root);
    }
    own.add(root);
    latest.records.set(record, new Set([...(latest.records.get(record) ?? []), ...pending.before.keys()]));
    latest.operations.push(...operations);
    for ( const [uuid, before] of pending.before ) if ( !latest.before.has(uuid) ) latest.before.set(uuid, before);
    for ( const {mutationPlan} of operations ) {
      if ( !mutationPlan?.conditionId ) continue;
      latest.given.add(mutationPlan.conditionId);
      if ( Number(mutationPlan.levels) < 0 ) latest.removed.add(mutationPlan.conditionId);
    }
    for ( const part of leftInPlace(state, options) ) latest.left.add(part);
  }

  /** A resolution's follow-ups are written: what its creatures look like now is what taking it back expects to find. */
  function settled(record: ResolutionRecord) {
    for ( const uuid of latest?.records.get(record) ?? [] ) latest!.after.set(uuid, fingerprint(latest!, latest!.before.get(uuid)!.actor));
  }

  const offers = (resolutionId: unknown) => isActiveGM() && Boolean(latest) && (latest!.root === resolutionId);

  /** Why `resolutionId` can't be taken back now (`code` a WILDPATH.TAKEBACK key), else null. */
  function refusal(resolutionId: unknown): {code: string; name?: string} | null {
    if ( !latest || !offers(resolutionId) ) return {code: "NotNewest"};
    const {root} = latest;
    if ( [...latest.records.keys()].some(isRunning) || [...records()].some(record => record.resolutionId.includes(root) && isRunning(record)) ) return {code: "Busy"};
    for ( const [uuid, {actor}] of latest.before ) {
      if ( (fromUuidSync(uuid) !== actor) || (latest.after.get(uuid) !== fingerprint(latest, actor)) ) return {code: "Changed", name: actor.name ?? ""};
    }
    return null;
  }

  /** One creature's effects and follow-up numbers, as they were before the Action; what of it stays ended is added to `left`. */
  async function restore(group: Group, {actor, source, effects: before}: Before) {
    const now = actor.toObject(true);
    const updates: Data = {};
    // A form's Hit Points are its own: they stay with it.
    if ( !group.left.has("form") ) for ( const path of [HEALTH, DEATH_SAVES] ) {
      if ( !same(at(now, path), at(source, path)) ) updates[path] = at(source, path);
    }
    if ( Object.keys(updates).length ) await actor.update(updates, UNDO);

    const sustains = ["area", "summon", "form"].some(part => group.left.has(part as LeftPart));
    const known = new Map(before.map(effect => [effect._id, effect]));
    const present = new Set<unknown>();
    for ( const effect of collectionContents(actor.effects ?? []) as TakeBackEffect[] ) {
      const data = withoutStats(effect.toObject());
      const old = known.get(data._id);
      present.add(data._id);
      if ( !old ) {
        // The caster's mark of a spell that left nothing standing goes too; one that did keeps the End button.
        if ( concerns(group, data) || (!sustains && flagsOf(data).concentrationMarker) ) await effect.delete(NOT_ENDED);
      } else if ( concerns(group, data) && !same(old, data) ) {
        const {_id, ...values} = old;
        await effect.update(values, UNDO);
      }
    }
    const gone = before.filter(effect => !present.has(effect._id));
    // Concentration that ended is not started again, unless this Action took the effect off itself (Dispel Magic).
    const back = gone.filter(effect => concerns(group, effect)
      && (!flagsOf(effect).conditionEffect?.concentration || group.removed.has(conditionOf(effect))));
    if ( back.length ) await actor.createEmbeddedDocuments("ActiveEffect", back, {keepId: true, ...UNDO});
    if ( back.length < gone.length ) group.left.add("effects");

    for ( const note of TURN_NOTES ) {
      const [was, is] = [at(source, `flags.wildpath.${note}`), at(now, `flags.wildpath.${note}`)];
      if ( same(was, is) ) continue;
      // Unset first: setting an object only merges into it.
      if ( is != null ) await actor.unsetFlag("wildpath", note);
      if ( was != null ) await actor.setFlag("wildpath", note, was);
    }
  }

  /** Takes back `resolutionId`, once: `{ok, left}`, else `{ok: false, code}`. */
  async function take(resolutionId: unknown): Promise<{ok: boolean; code?: string; name?: string; left?: LeftPart[]}> {
    const refused = refusal(resolutionId);
    if ( refused || !latest ) return {ok: false, ...refused};
    const group = latest;
    latest = null;
    const {failures}: {failures: unknown[]} = await rollbackOperations(group.operations.filter(operation => !operation.mutationPlan?.conditionId));
    for ( const before of group.before.values() ) {
      try {
        await restore(group, before);
      } catch (error) {
        failures.push({actor: before.actor.uuid, error});
      }
    }
    if ( failures.length ) notice("WILDPATH.TAKEBACK.Failed", {name: group.name}, failures);
    return {ok: true, left: [...group.left]};
  }

  /** The active GM's button on the newest Action's card, and on every client what a taken-back card says. */
  function onRender(message: Card, html: HTMLElement) {
    const {resolutionId, takenBack} = message.flags?.wildpath ?? {};
    const card = html?.querySelector?.(".resolution-card");
    if ( !card || !resolutionId ) return;
    const {i18n} = (globalThis as unknown as {game: {i18n: I18n}}).game;
    if ( takenBack ) {
      const note = document.createElement("p");
      note.className = "card-taken-back";
      note.textContent = [i18n.localize("WILDPATH.TAKEBACK.Done"), leftText(takenBack, i18n)].filter(Boolean).join(" ");
      card.append(note);
      return;
    }
    if ( !offers(resolutionId) ) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "wildpath-take-back";
    button.dataset.resolutionId = resolutionId;
    button.textContent = i18n.localize("WILDPATH.TAKEBACK.Button");
    button.addEventListener("click", event => {
      event.preventDefault();
      void press(message, resolutionId);
    });
    card.append(button);
  }

  async function press(message: Card, resolutionId: string) {
    const refuse = ({code, name=""}: {code?: string; name?: string}) => void notice(`WILDPATH.TAKEBACK.${code ?? "NotNewest"}`, {name});
    const early = refusal(resolutionId);
    if ( early || !latest ) return refuse(early ?? {});
    const {game: {i18n}, foundry: {applications: {api: {DialogV2}}, utils: {escapeHTML}}} = globalThis as unknown as {game: {i18n: I18n};
      foundry: {applications: {api: {DialogV2: {confirm(options: Data): Promise<boolean>}}}; utils: {escapeHTML(text: string): string}}};
    const left = leftText([...latest.left], i18n);
    const yes = await DialogV2.confirm({classes: ["wildpath", "themed", "theme-light"], window: {title: i18n.localize("WILDPATH.TAKEBACK.Button")},
      content: `<p>${escapeHTML(i18n.format("WILDPATH.TAKEBACK.Ask", {name: latest.name}))}</p>${left ? `<p>${escapeHTML(left)}</p>` : ""}`, rejectClose: false});
    if ( !yes ) return;
    const taken = await take(resolutionId);
    if ( !taken.ok ) return refuse(taken);
    await message.update({"flags.wildpath.takenBack": taken.left});
  }

  return {prepare, commit, settled, offers, refusal, take, onRender};
}

interface I18n {localize(key: string): string; format(key: string, data: Data): string}

const leftText = (left: readonly LeftPart[], i18n: I18n) => (left.length ? i18n.format("WILDPATH.TAKEBACK.Left",
  {parts: left.map(part => i18n.localize(`WILDPATH.TAKEBACK.Part.${part}`)).join(", ")}) : "");

/** An older Action's button goes as a newer Action commits. */
function withdrawButtons(root: string) {
  const {document} = globalThis as {document?: Document};
  for ( const button of document?.querySelectorAll?.<HTMLElement>(".wildpath-take-back") ?? [] ) if ( button.dataset.resolutionId !== root ) button.remove();
}
