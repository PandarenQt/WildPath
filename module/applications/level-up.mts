/**
 * The level-up dialog (G8, BG3-style): one form for what a class level (with its subclass's), a species or a
 * background asks; what it grants is added without asking. The rules are helpers/level-up.mts.
 */
import {choiceOptions, groupedOptions, ownSpells, raisedPools, spellSwapsOf, increasesOf, levelRecords, restSwapsOf, spellChoiceOptions, hitPointsForLevel, improvementUpdates, multiclassShortfalls, ORIGIN_TYPES, poolOptions, TOOLS, toolKey,
  stepsForLevel, subclassClasses, subclassFollowing, undoableLevel, unmetPrerequisites, WEAPONS} from "../helpers/level-up.mjs";
import type {AdvancementEntry, OwnSpell, LevelRecord, LevelStep, PrerequisiteFacts, Prerequisites} from "../helpers/level-up.mjs";
import {hitDiePoolId, preparedSpellCount, preparedSpellLimit} from "../helpers/spellcasting.mjs";
import {actorAbilityModifier, attackProficient} from "../helpers/combat-statistics.mjs";
import {classRecordsFromItems} from "../documents/actor.mjs";
import {optionFacts} from "../helpers/action-definition-summary.mjs";
import {itemActionLines} from "./action-facts.mjs";
import {giveItem} from "../helpers/crafting.mjs";
import {donningOf} from "../helpers/combat.mjs";
import {grantItemsFor} from "../resolvers/foundry-multiplayer-runtime.mjs";
import {isBatchGrant} from "../adapters/foundry-v14-temporary-items.mjs";
import {offeredEntries} from "../helpers/spell-catalog.mjs";
import type {IndexEntry} from "../helpers/spell-catalog.mjs";
import {askForm} from "./ability-scores.mjs";
import {requestShownDice} from "../adapters/foundry-digital-roll-provider.mjs";
import {noticeText} from "../helpers/gm-notice.mjs";
import {levellingProblems} from "../adapters/foundry-v14-companion-limits.mjs";

type Data = Record<string, unknown>;
interface ProgressionSystem {
  levels?: number; hitDie?: number; identifier?: string; original?: boolean; advancement?: AdvancementEntry[];
  primaryAbility?: {abilities?: string[]; all?: boolean};
}
export interface LevelItem {id: string; name: string; type: string; system: ProgressionSystem; update(data: Data): Promise<unknown>}
export interface LevelActor {
  uuid: string; name: string; flags?: {wildpath?: {levelWrite?: Record<string, string>}}; system: Data & {abilities?: Record<string, {value?: number; base?: number}>; skills?: Record<string, {proficiency?: number}>;
    training?: Record<string, string[]>; currency?: Record<string, number>; resources: {health: {base: number; value: number; max?: number; perLevelFortitude?: number | null}}};
  items: {filter(fn: (item: LevelItem) => boolean): LevelItem[]; get?(id: string): {update(data: Data): Promise<unknown>} | undefined};
  toObject(source?: boolean): {system: {pools: Array<{id: string; value: number}>}; items: Array<Data & {_id: string; system: Data}>};
  /** A prepared copy that is stored nowhere (V14 Document#clone). */
  clone(data: Data, context: {keepId: boolean}): {system: {resources: {health: {max: number}}}};
  update(data: Data, options?: Data): Promise<unknown>;
  recordsSettled?(): Promise<void>;
  getGrantedResources?(): Array<{id: string; current: number; maximum: number}>;
  /** A rule's proficiencies with these (`weapon.martial`). */
  getProficiencies?(domains: string[]): Array<{level?: string}>;
  createEmbeddedDocuments(type: string, data: Data[], options?: Data): Promise<LevelItem[]>;
  deleteEmbeddedDocuments(type: string, ids: string[]): Promise<unknown>;
  getActiveTokens(linked?: boolean, document?: boolean): Array<{update(data: Data): Promise<unknown>}>;
}
interface Globals {
  foundry: {applications: {ux: {TextEditor: {implementation: {enrichHTML(html: string, options: Data): Promise<string>}}}; instances: Map<string, {close(): Promise<unknown>; position: {top: number}; setPosition(position: {top: number}): unknown}>; api: {DialogV2: {confirm(config: Data): Promise<unknown>}}};
    utils: {escapeHTML(text: string): string; randomID(): string; mergeObject(target: Data, source: Data): Data}};
  game: {user?: {isGM?: boolean}; i18n: {localize(key: string): string; format(key: string, data: Data): string};
    packs: Iterable<{documentName: string; metadata?: {packageName?: string}; getIndex(options: {fields: string[]}): Promise<Iterable<IndexEntry>>}>;
    settings: {get(scope: string, key: string): unknown}; items: {fromCompendium(document: unknown): Data}};
  CONFIG: {WILDPATH: {ABILITIES: Record<string, {label: string}>; SKILLS: Record<string, {label: string}>}};
  fromUuid(uuid: string): Promise<unknown>;
  fromUuidSync(uuid: string): {name?: string} | null;
  ui: {notifications: {warn(message: string): void}};
}

const globals = () => globalThis as unknown as Globals;
const localize = (key: string) => globals().game.i18n.localize(key);
const format = (key: string, data: Data) => globals().game.i18n.format(key, data);
const escape = (text: unknown) => globals().foundry.utils.escapeHTML(String(text ?? ""));
/** Its stored score (`base`), not one raised while something applies (a Belt of Giant Strength, a form): what an increase raises. */
const storedScore = (ability?: {value?: number; base?: number}) => Number(ability?.base ?? ability?.value) || 10;
/** A size's Token footprint in grid spaces. */
const TOKEN_SIZES: Record<string, number> = {tiny: 0.5, small: 1, medium: 1, large: 2, huge: 3, gargantuan: 4};
/** The feats an Ability Score Improvement may be instead (2024): Epic Boons from level 19. */
const FEATS = ["origin", "general"];

/** The 2024 label of a trait key: a skill, a save, or training ("Weapons: Martial"; within a choice, "Martial"). */
function traitLabel(key: string, {kindless=false}: {kindless?: boolean}={}) {
  const {ABILITIES, SKILLS} = globals().CONFIG.WILDPATH;
  const [kind = "", ...rest] = key.split(":");
  const value = rest.join(":");
  if ( kind === "skills" ) return localize(SKILLS[value]?.label ?? value);
  if ( kind === "saves" ) return format("WILDPATH.LEVELUP.Save", {ability: localize(ABILITIES[value]?.label ?? value)});
  if ( kind === "languages" ) {
    const language = localize(`WILDPATH.LANGUAGES.${value}`);
    return kindless ? language : `${localize("WILDPATH.SHEET.Training.languages")}: ${language}`;
  }
  if ( (kind === "tools") && Object.hasOwn(TOOLS, value) ) {
    const tool = localize(`WILDPATH.TOOLS.${value}`);
    return kindless ? tool : `${localize("WILDPATH.SHEET.Training.tools")}: ${tool}`;
  }
  const name = (kind === "expertise") && SKILLS[value] ? localize(SKILLS[value].label) : value.split(/[-:]/u).map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
  return kindless ? name : `${localize(`WILDPATH.SHEET.Training.${kind}`)}: ${name}`;
}

/** Whether a creature already has a trait, so a choice does not offer it again. */
function hasTrait(key: string, system: LevelActor["system"], freed: ReadonlySet<string>=new Set()) {
  if ( freed.has(key) ) return false;
  const [kind = "", ...rest] = key.split(":");
  const value = rest.join(":");
  if ( kind === "skills" ) return (system.skills?.[value]?.proficiency ?? 0) > 0;
  // Expertise is for a skill not yet expert; one not yet proficient waits for this dialog's pick (watchForm).
  if ( kind === "expertise" ) return (system.skills?.[value]?.proficiency ?? 0) >= 2;
  if ( kind === "saves" ) return (system.abilities?.[value] as {saveProficient?: boolean} | undefined)?.saveProficient === true;
  // A tool typed on the sheet by its name is the one a choice offers by its key.
  if ( kind === "tools" ) return (system.training?.tools ?? []).some(tool => toolKey(tool) === value);
  return (system.training?.[kind] ?? []).includes(value);
}

/** Whether a mastery is not for a weapon its creature lacks proficiency with, counting the training (`gained`) this level gives. */
function canMaster(key: string, actor: LevelActor, gained: readonly string[]) {
  const [kind, base = ""] = key.split(":");
  const category = Object.keys(WEAPONS).find(name => WEAPONS[name]!.includes(base));
  if ( (kind !== "masteries") || !category ) return true;
  return attackProficient({system: {training: {weapons: [...(actor.system.training?.weapons ?? []), ...gained]}},
    getProficiencies: (domains: string[]) => actor.getProficiencies?.(domains) ?? []}, {proficient: true, weapon: {category, base}});
}

/**
 * A creature's pool maxima by id, for what a level adds to them (raisedPools). Not a pool that nothing refills (Heroic
 * Inspiration), nor one that starts below its maximum (a Multiattack's attacks).
 */
export function poolMaxima(actor: LevelActor): Record<string, number> {
  const partial = new Set((actor.getGrantedResources?.() ?? []).filter(({current, maximum}) => current < maximum).map(({id}) => id));
  return Object.fromEntries(((actor.system.pools ?? []) as Array<{id: string; max: number; recovery?: string}>)
    .filter(({id, recovery}) => (recovery !== "none") && !partial.has(id)).map(({id, max}) => [id, max]));
}

interface View {feats: IndexEntry[]; subclasses: IndexEntry[]; hitPoints: string | null;
  /** Each compendium option's prerequisites and identifier, by uuid; and whether its creature may take it at this level. */
  entries: Map<string, IndexEntry>; allows(uuid: string, level: number): boolean;
  /** What this level grants without asking, by uuid: a spell among it is not offered too (a Druid's Speak with Animals). */
  granted: ReadonlySet<string>;
  /** The spells each subclass offered always gives at this level, by its uuid: not to pick while it is the one chosen. */
  gives: ReadonlyMap<string, readonly string[]>;
  /** Its creature's Items, and the training it loses (`skills:insight`), both without what an Item being replaced gave. */
  items: LevelItem[]; freed: ReadonlySet<string>;
  /** What an Item being replaced added to each ability score, which goes with it. */
  lost: Record<string, number>;
  /** The weapon training this level grants (`martial`, `rapier`). */
  weapons: readonly string[]}

/** A button that opens what Items (`uuids`, comma-joined) do under their option (toggleInfo), or those the list `select` has chosen. */
const infoButton = (label: string, {uuids="", select=""}: {uuids?: string; select?: string}) => `<button type="button" class="level-up-info" ${
  select ? `data-select="${select}"` : `data-uuids="${escape(uuids)}"`} aria-expanded="false" aria-label="${
  escape(format("WILDPATH.LEVELUP.About", {name: label}))}"><i class="fa-solid fa-circle-info" aria-hidden="true"></i></button>`;
const checkbox = (name: string, value: string, label: string, {checked=false, needs="", uuids=""}: {checked?: boolean; needs?: string; uuids?: string}={}) =>
  `<div class="level-up-option"><label><input type="checkbox" name="${name}" value="${escape(value)}"${checked ? " checked" : ""}${
    needs ? ` data-needs="${escape(needs)}"` : ""}> ${escape(label)}</label>${uuids ? infoButton(label, {uuids}) : ""}</div>`;
/** The compendium weapon a mastery is for ("masteries:longsword"), whose facts name its mastery property; "" for another trait. */
function weaponOf(key: string, entries: ReadonlyMap<string, IndexEntry>): string {
  if ( !key.startsWith("masteries:") ) return "";
  const forms = [...entries.values()].filter(({flags}) => (flags?.wildpath?.source?.type === "weapon")
    && (flags.wildpath.source.identifier === key.slice("masteries:".length)));
  // The weapon itself keeps its source's id; its other forms (two-handed, thrown) have ids of their own.
  return (forms.find(({uuid, flags}) => uuid.endsWith(`.${flags!.wildpath!.source!.id}`)) ?? forms[0])?.uuid ?? "";
}

/** What Items (`uuids`, comma-joined) do: their facts and description, each text once (a spell's Items share theirs). */
async function infoHtml(uuids: string): Promise<string> {
  const {foundry: {applications: {ux: {TextEditor}}}, fromUuid} = globals();
  const documents = (await Promise.all(uuids.split(",").map(uuid => fromUuid(uuid)))) as Array<{system?: {description?: string; definition?: unknown}} | null>;
  const parts = new Set<string>();
  for ( const document of documents ) {
    // What it does, as its own sheet says it.
    const facts = document?.system?.definition ? [...optionFacts(document.system.definition, localize), ...itemActionLines(document).map(line => line.join(" "))] : [];
    if ( facts.length ) parts.add(`<p class="hint">${escape(facts.join(" · "))}</p>`);
    if ( document?.system?.description ) parts.add(await TextEditor.implementation.enrichHTML(document.system.description, {relativeTo: document}));
  }
  return [...parts].join("") || `<p>${localize("WILDPATH.LEVELUP.NoDescription")}</p>`;
}

/** Open or close what an option's button tells of, in the row under it. */
async function toggleInfo(button: HTMLButtonElement, form: HTMLFormElement) {
  const open = button.getAttribute("aria-expanded") !== "true";
  button.setAttribute("aria-expanded", String(open));
  const option = button.parentElement!;
  if ( !open ) return option.nextElementSibling?.remove();
  const {uuids, select} = button.dataset;
  const panel = option.ownerDocument.createElement("div");
  panel.className = "level-up-description";
  panel.setAttribute("role", "status");
  option.after(panel);
  panel.innerHTML = await infoHtml(uuids ?? form.querySelector<HTMLSelectElement>(`select[name="${select}"]`)!.value);
  // Grown by it, the dialog moves up so its Confirm stays on the screen (setPosition keeps a window inside it).
  const dialog = globals().foundry.applications.instances?.get(form.closest?.("dialog")?.id ?? "");
  dialog?.setPosition({top: dialog.position.top});
}
const nameOf = (uuid: string) => globals().fromUuidSync(uuid)?.name ?? uuid;
const warnMissing = (uuid: string) => globals().ui.notifications.warn(noticeText(format("WILDPATH.LEVELUP.EquipmentMissing", {name: nameOf(uuid)})));
/** Its name, with a prerequisite it can't check shown beside it ("Agonizing Blast (Warlock Cantrip That Deals Damage)"). */
const labelOf = (uuid: string, view: View) => {
  const text = view.entries.get(uuid)?.flags?.wildpath?.prerequisites?.text;
  return `${view.entries.get(uuid)?.name ?? nameOf(uuid)}${text ? ` (${text})` : ""}`;
};

/** Where watchForm says how many of a step's choices are made. */
const CHOSEN = " <span data-chosen></span>";

/** A choice nothing is left for, said rather than skipped; the level can still be taken. */
const noOptions = (legend: string) => `<fieldset data-empty>${legend}<p class="hint">${localize("WILDPATH.LEVELUP.NoOptions")}</p></fieldset>`;

interface SpellOption {value: string; label: string; level: number; checked?: boolean; uuids?: string}
/** Spells as options, those of each level (`byLevel`) under their own heading. */
const spellBoxes = (options: readonly SpellOption[], name: string, byLevel: boolean) => options.map((option, at) => `${
  (byLevel && (option.level !== options[at - 1]?.level)) ? `<p class="hint">${option.level ? format("WILDPATH.ITEMSHEET.Level", {level: option.level})
    : localize("WILDPATH.LEVELUP.Step.cantrips")}</p>` : ""}${checkbox(name, option.value, option.label,
  {checked: option.checked === true, uuids: option.uuids ?? option.value})}`).join("");
const sourceOf = (item: LevelItem) => String((item as HeldItem)._stats?.compendiumSource ?? "");
const isActive = (item: LevelItem) => (item as HeldItem).system.active !== false;

/** The list of what a step may replace: each one's Items' ids, comma-joined, by name; "" when there is none. */
const replaceList = (name: string, options: ReadonlyArray<{value: string; label: string}>) => (!options.length ? ""
  : `<label>${localize("WILDPATH.LEVELUP.Replace")} <select name="${name}.replace" data-replace>
        <option value="">${localize("WILDPATH.LEVELUP.ReplaceNone")}</option>${options.map(({value, label}) =>
    `<option value="${escape(value)}">${escape(label)}</option>`).join("")}</select></label>`);

/**
 * A choice of spells (Magic Initiate, a class's cantrips or spells): one option per spell, not one its creature already
 * has or gets at this level (spellChoiceOptions; one replaced before may be picked again). A class's may be left open
 * (`optional`), are listed by level, and may replace one it has where the class allows it at that level.
 */
function spellChoiceHtml(entry: LevelStep["entry"], name: string, legend: string, view: View, {optional=false}={}): string {
  const owned = new Set([...view.granted, ...view.items.filter(isActive).map(sourceOf)]);
  const options = spellChoiceOptions(view.entries.values(), entry.pool, owned);
  const replace = entry.replacement ? replaceList(name, ownSpells(view.items as HeldItem[], entry.pool?.spellLists ?? [], {cantrips: entry.pool?.spellLevel === 0})
    .filter(({level}) => level <= (entry.pool?.maxSpellLevel ?? 0))
    .map(({items, name: label}) => ({value: items.map(({id}) => id).join(","), label}))) : "";
  if ( !entry.count && (!replace || !options.length) ) return "";
  if ( !options.length ) return noOptions(legend);
  return `<fieldset data-count="${entry.count}"${optional ? " data-optional" : ""}>${legend}<p class="hint">${
    entry.count ? format(`WILDPATH.LEVELUP.${optional ? "ChooseUpTo" : "Choose"}`, {count: entry.count}) : localize("WILDPATH.LEVELUP.ReplaceOnly")}${CHOSEN}</p>${replace}
    ${spellBoxes(options, name, !!entry.pool?.maxSpellLevel)}<p class="hint" role="status" data-given></p></fieldset>`;
}

/** One step's form section, or "" when it neither gives nor asks anything. */
function stepHtml(step: LevelStep, index: number, actor: LevelActor, view: View): string {
  const {entry} = step;
  const name = `s${index}`;
  const legend = `<legend>${escape(step.title ?? localize(`WILDPATH.LEVELUP.Step.${step.kind}`))}</legend>`;
  switch ( step.kind ) {
    case "grant": {
      const items = entry.items ?? [];
      if ( !items.length ) return "";
      return `<fieldset>${legend}${items.map(uuid => (entry.optional ? checkbox(name, uuid, nameOf(uuid), {checked: true, uuids: uuid})
        : `<div class="level-up-option">${escape(nameOf(uuid))}${infoButton(nameOf(uuid), {uuids: uuid})}</div>`)).join("")}</fieldset>`;
    }
    case "choice": {
      // Not what it already has; one it has may be replaced where the class allows it (Fighting Style, Invocations).
      // Only what it meets the prerequisites of, at this class level (an Invocation's "Warlock 5").
      if ( entry.pool?.spellLists ) return spellChoiceHtml(entry, name, legend, view);
      const pool = entry.items ?? (entry.pool?.subtype ? [...view.entries.values()].filter(option => option.flags?.wildpath?.source?.subtype
        === entry.pool!.subtype).map(option => option.uuid) : []);
      const {options: all, owned} = choiceOptions(pool, view.items as unknown as Parameters<typeof choiceOptions>[1]);
      // One option per source: a rune's Items together (its value their uuids, comma-joined).
      const groupOf = (uuid: string) => {
        const id = view.entries.get(uuid)?.flags?.wildpath?.source?.id;
        return id ? `${uuid.split(".Item.")[0]}:${id}` : null;
      };
      const options = groupedOptions(all.filter(uuid => view.allows(uuid, Number(entry.level) || 0)), groupOf);
      // What it may replace, the same way: a rune's Items together (their ids, comma-joined).
      const ownedSource = new Map(view.items.map(item => [item.id,
        (item as {flags?: {wildpath?: {source?: {id?: string}}}}).flags?.wildpath?.source?.id ?? null]));
      const names = new Map(owned.map(item => [item.id, item.name]));
      // A level that only lets one be replaced lets a creature with none pick its first (it was left open at an earlier one).
      const missed = !entry.count && !!entry.replacement && !owned.length;
      const count = missed ? 1 : (entry.count ?? 0);
      const replaceable = groupedOptions(owned.map(item => item.id), id => ownedSource.get(id) ?? null);
      const replace = entry.replacement ? replaceList(name, replaceable.map(value => ({value,
        label: value.includes(",") ? (names.get(value.split(",")[0]!) ?? "").replace(/ \([^)]*\)$/u, "") : (names.get(value) ?? value)}))) : "";
      if ( !options.length ) return entry.count ? noOptions(legend) : "";
      if ( !count && !replace ) return "";
      return `<fieldset data-count="${count}"${missed ? " data-optional" : ""}>${legend}<p class="hint">${
        count ? format(`WILDPATH.LEVELUP.${missed ? "ChooseUpTo" : "Choose"}`, {count}) : localize("WILDPATH.LEVELUP.ReplaceOnly")}${CHOSEN}</p>
        ${replace}${options.map(value => checkbox(name, value, value.includes(",")
          ? labelOf(value.split(",")[0]!, view).replace(/ \([^)]*\)$/u, "") : labelOf(value, view), {uuids: value})).join("")}</fieldset>`;
    }
    case "cantrips": case "spells": return spellChoiceHtml(entry, name, legend, view, {optional: true});
    case "trait": {
      const skills = Object.keys(globals().CONFIG.WILDPATH.SKILLS);
      const grants = (entry.grants ?? []).map(key => `<div class="level-up-option" data-key="${escape(key)}">${escape(traitLabel(key))}</div>`).join("");
      const choices = (entry.choices ?? []).map((choice, at) => {
        // Not what it already has, nor what this step grants (the Acolyte's Common), nor a mastery it could not use.
        const options = poolOptions(choice.pool, {skills}).filter(key => !hasTrait(key, actor.system, view.freed) && !(entry.grants ?? []).includes(key)
          && canMaster(key, actor, view.weapons));
        if ( !options.length ) return "";
        return `<div data-count="${choice.count}"><p class="hint">${format("WILDPATH.LEVELUP.Choose", {count: choice.count})}${CHOSEN}</p>
          ${options.map(key => checkbox(`${name}.${at}`, key, traitLabel(key, {kindless: true}), {uuids: weaponOf(key, view.entries), needs: (key.startsWith("expertise:")
            && !((actor.system.skills?.[key.slice(10)]?.proficiency ?? 0) > 0)) ? `skills:${key.slice(10)}` : ""})).join("")}</div>`;
      }).join("");
      return (grants || choices) ? `<fieldset>${legend}${grants}${choices}</fieldset>` : "";
    }
    case "improvement": {
      const {ABILITIES} = globals().CONFIG.WILDPATH;
      const fixed = Object.entries(entry.fixed ?? {}).map(([ability, value]) => `${escape(localize(ABILITIES[ability]?.label ?? ability))} +${value}`).join(", ");
      const raises = fixed ? `<p>${format("WILDPATH.LEVELUP.IncreaseFixed", {abilities: fixed, max: entry.max ?? 20})}</p>` : "";
      if ( !entry.points ) return raises ? `<fieldset>${legend}${raises}</fieldset>` : "";
      const inputs = (entry.abilities ?? []).map(ability => {
        const score = storedScore(actor.system.abilities?.[ability]) - (view.lost[ability] ?? 0);
        // Only what the score has room for, after this step's fixed raises.
        const room = Math.max((entry.max ?? 20) - score - (entry.fixed?.[ability] ?? 0), 0);
        return `<label class="level-up-ability">${escape(localize(ABILITIES[ability]?.label ?? ability))}
        <span>${score}</span> +
        <input type="number" name="${name}.${ability}" value="0" min="0" max="${Math.min(entry.cap ?? 2, room)}" step="1"></label>`;
      }).join("");
      const feats = entry.feat ? `<div class="level-up-pick"><label>${localize("WILDPATH.LEVELUP.Feat")} <select name="${name}.feat"><option value="">${
        localize("WILDPATH.LEVELUP.NoFeat")}</option>${view.feats.map(feat => `<option value="${escape((feat.uuids ?? [feat.uuid]).join(","))}">${escape(labelOf(feat.uuid, view)
        .replace(/ \([^)]*\)$/, (suffix) => ((feat.uuids?.length ?? 1) > 1 ? "" : suffix)))}</option>`).join("")}</select></label>${infoButton(localize("WILDPATH.LEVELUP.Feat"), {select: `${name}.feat`})}</div>` : "";
      return `<fieldset data-points="${entry.points}">${legend}${raises}<p class="hint">${format(`WILDPATH.LEVELUP.${entry.feat ? "Increase" : "IncreaseOnly"}`,
        {points: entry.points, cap: entry.cap ?? 2, max: entry.max ?? 20})}${CHOSEN}</p><div class="level-up-abilities">${inputs}</div>${feats}</fieldset>`;
    }
    // None offered (a homebrew class without one, its source turned off): the level can still be taken.
    case "subclass": return !view.subclasses.length ? `<fieldset>${legend}<p class="hint">${localize("WILDPATH.LEVELUP.NoSubclass")}</p></fieldset>` : `<fieldset data-pick>${legend}<p class="hint">${CHOSEN}</p><div class="level-up-pick"><select name="${name}" data-subclass required><option value=""></option>${
      view.subclasses.map(entry => `<option value="${escape(entry.uuid)}" data-gives="${escape((view.gives.get(entry.uuid) ?? []).join(","))}">${escape(entry.name)}</option>`).join("")}</select>${infoButton(localize("WILDPATH.LEVELUP.Step.subclass"), {select: name})}</div></fieldset>`;
    case "size": {
      const sizes = entry.sizes ?? [];
      if ( sizes.length < 2 ) return "";
      return `<fieldset>${legend}<select name="${name}">${sizes.map(size => `<option value="${size}"${size === "medium" ? " selected" : ""}>${
        escape(localize(`WILDPATH.SIZES.${size}`))}</option>`).join("")}</select></fieldset>`;
    }
    case "equipment": {
      // An Item to pick (an instrument) has its own list, open while its option is the one chosen.
      const options = (entry.options ?? []).map(({items, coins}, at) => {
        const counted = (count: number | undefined, label: string) => (((count ?? 1) > 1) ? `${count} × ${label}` : label);
        const parts = [...items.filter(({uuids}) => uuids.length === 1).map(({uuids, count}) => counted(count, labelOf(uuids[0]!, view))),
          ...Object.entries(coins ?? {}).map(([coin, count]) => `${count} ${localize(`WILDPATH.COINS.${coin}`)}`)];
        const picks = items.map(({uuids, count}, pick) => ((uuids.length < 2) ? "" : `<select name="${name}.${at}.${pick}" aria-label="${
          localize("WILDPATH.LEVELUP.PickItem")}" required><option value="">${localize("WILDPATH.LEVELUP.PickItem")}</option>${
          uuids.map(uuid => `<option value="${escape(uuid)}">${escape(counted(count, labelOf(uuid, view)))}</option>`).join("")}</select>`)).join("");
        return `<div><label class="level-up-option"><input type="radio" name="${name}" value="${at}"> ${escape(parts.join(", "))}</label>${picks}</div>`;
      });
      if ( !options.length ) return "";
      return `<fieldset data-one>${legend}<p class="hint">${CHOSEN}</p>${options.join("")}<div><label class="level-up-option"><input type="radio" name="${name}" value="none"> ${
        localize("WILDPATH.LEVELUP.NoEquipment")}</label></div></fieldset>`;
    }
    default: return "";
  }
}

/**
 * A count is met exactly (a `data-optional` one at most, but at least `data-min` and the one taken in place of another), points are spent exactly, as many as the scores have room for (or a feat is taken), a required select is set, one
 * of a `data-one` step's options is chosen: then OK. An option
 * that needs a trait (Expertise in a skill not yet proficient) waits until this dialog grants or picks it. A spell the
 * subclass chosen here always gives can't be picked, and a line under the spells says so. At most
 * `data-swaps` of a group's picks are new ones (a Long Rest's changes). Until then a line beside OK names the steps still open.
 */
function watchForm(form: HTMLFormElement, ok: HTMLButtonElement | null) {
  const missing = form.querySelector<HTMLElement>(".level-up-missing");
  const check = () => {
    const open = new Set<Element | null>();
    const need = (element: HTMLElement, done: boolean) => {
      if ( !done ) open.add(element.closest("fieldset"));
    };
    const tell = (group: HTMLElement, count: number, of: number, key="Chosen") => {
      const line = group.querySelector<HTMLElement>("[data-chosen]");
      if ( line ) line.textContent = of ? format(`WILDPATH.LEVELUP.${key}`, {count, of}) : "";
    };
    const given = new Set([...form.querySelectorAll<HTMLElement>("[data-key]")].map(element => element.dataset.key)
      .concat([...form.querySelectorAll<HTMLInputElement>("input[type=checkbox]:checked:not([data-needs])")].map(box => box.value)));
    // One option is picked once: a Fighting Style in its own step or in a subclass's other one.
    const chosen = (box: HTMLInputElement) => [...form.querySelectorAll<HTMLInputElement>("input[type=checkbox]:checked")]
      .some(other => (other !== box) && (other.value === box.value) && (other.name !== box.name));
    const gives = new Set(form.querySelector<HTMLSelectElement>("select[data-subclass]")?.selectedOptions?.[0]?.dataset.gives?.split(","));
    const always = (box: HTMLInputElement) => box.value.split(",").some(uuid => gives.has(uuid));
    const blocked = (box: HTMLInputElement) => (!!box.dataset.needs && !given.has(box.dataset.needs)) || always(box) || (!box.checked && chosen(box));
    for ( const group of form.querySelectorAll<HTMLElement>("[data-count]") ) {
      const boxes = [...group.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
      for ( const box of boxes ) if ( blocked(box) ) box.checked = false;
      const told = group.querySelector<HTMLElement>("[data-given]");
      const names = boxes.filter(always).map(box => box.closest("label")?.textContent?.trim() ?? "").join(", ");
      if ( told ) told.textContent = names && format("WILDPATH.LEVELUP.SubclassGives", {spells: names});
      // Replacing one it has picks one more in its place.
      const replacing = group.querySelector<HTMLSelectElement>("select[data-replace]")?.value ? 1 : 0;
      const wanted = Math.min((Number(group.dataset.count) || 0) + replacing, boxes.filter(box => !blocked(box)).length);
      const checked = boxes.filter(box => box.checked).length;
      const full = boxes.filter(box => box.checked && !box.defaultChecked).length >= Number(group.dataset.swaps ?? Infinity);
      for ( const box of boxes ) box.disabled = blocked(box) || (!box.checked && ((checked >= wanted) || (full && !box.defaultChecked)));
      tell(group, checked, wanted);
      need(group, (group.dataset.optional !== undefined) ? (checked >= Math.min((Number(group.dataset.min) || 0) + replacing, wanted)) : (checked === wanted));
    }
    for ( const group of form.querySelectorAll<HTMLElement>("[data-points]") ) {
      const feat = group.querySelector("select")?.value;
      const inputs = [...group.querySelectorAll<HTMLInputElement>("input[type=number]")];
      for ( const input of inputs ) input.disabled = !!feat;
      // A typed number is not held to the input's max: what is past it adds nothing (improvementUpdates).
      const spent = inputs.reduce((sum, input) => sum + Math.min(Math.max(Math.floor(Number(input.value) || 0), 0), Number(input.max)), 0);
      const room = inputs.length ? inputs.reduce((sum, input) => sum + Number(input.max), 0) : Infinity;
      const points = Math.min(Number(group.dataset.points), room);
      tell(group, spent, feat ? 0 : points, "Spent");
      need(group, !!feat || (spent === points));
    }
    for ( const group of form.querySelectorAll<HTMLElement>("[data-one]") ) {
      const chosen = group.querySelector("input[type=radio]:checked");
      tell(group, chosen ? 1 : 0, 1);
      need(group, !!chosen);
      for ( const select of group.querySelectorAll("select") ) select.disabled = !chosen || !select.parentElement?.contains(chosen);
    }
    for ( const group of form.querySelectorAll<HTMLElement>("[data-pick]") ) tell(group, group.querySelector("select")?.value ? 1 : 0, 1);
    for ( const select of form.querySelectorAll<HTMLSelectElement>("select[required]:enabled") ) need(select, !!select.value);
    for ( const button of form.querySelectorAll<HTMLButtonElement>("button[data-select]") ) {
      button.disabled = !form.querySelector<HTMLSelectElement>(`select[name="${button.dataset.select}"]`)?.value;
    }
    if ( ok ) ok.disabled = open.size > 0;
    const steps = [...form.querySelectorAll("fieldset")].filter(step => open.has(step)).map(step => step.querySelector("legend")?.textContent ?? "");
    if ( missing ) missing.textContent = steps.length ? format("WILDPATH.LEVELUP.Missing", {steps: steps.join(", ")}) : "";
  };
  form.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLButtonElement>("button.level-up-info");
    if ( button ) void toggleInfo(button, form);
  });
  // Another feat or subclass chosen: what was told of the one before closes.
  form.addEventListener("change", event => {
    const button = form.querySelector<HTMLButtonElement>(`button[data-select="${(event.target as HTMLInputElement).name}"][aria-expanded="true"]`);
    if ( button ) void toggleInfo(button, form);
  });
  form.addEventListener("change", check);
  form.addEventListener("input", check);
  check();
}

/** What a creature brings to prerequisites: its classes' levels, abilities, training, spellcasting, Items by identifier and the picks recorded on them. */
function prerequisiteFacts(actor: LevelActor, held: LevelItem[]): Omit<PrerequisiteFacts, "level"> {
  const system = actor.system as Data & {classes?: Array<{id?: string; level?: number; spellcasting?: {progression?: string}}>};
  const classes = system.classes ?? [];
  const items = held.filter(entry => (entry as {system?: {active?: boolean}}).system?.active !== false) as unknown as
    Array<{name?: string; type?: string; system?: {identifier?: string}; flags?: {wildpath?: {source?: {identifier?: string}; training?: string[]}}}>;
  // By identifier, or its name as one (an Item converted before identifiers were kept: "Fighting Style").
  const slug = (name?: string) => String(name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return {classLevels: Object.fromEntries(classes.map(entry => [String(entry.id ?? ""), Number(entry.level) || 0])),
    abilities: Object.fromEntries(Object.entries(actor.system.abilities ?? {}).map(([key, ability]) => [key, Number(ability.value) || 10])),
    training: {armor: actor.system.training?.armor ?? [], weapons: actor.system.training?.weapons ?? []},
    spellcasting: classes.some(entry => entry.spellcasting?.progression && (entry.spellcasting.progression !== "none")),
    identifiers: new Set(items.flatMap(entry => [entry.flags?.wildpath?.source?.identifier, entry.system?.identifier, slug(entry.name),
      ...(entry.flags?.wildpath?.training ?? [])])
      .filter((key): key is string => !!key))};
}

/**
 * Ask which Item of a `type` (class, species, background) to take from the compendiums this world offers; null when closed.
 * Those of the same name say which book they are from.
 */
export async function pickFromCompendiums(type: string): Promise<unknown> {
  const label = localize(`TYPES.Item.${type}`);
  const entries = (await offeredEntries()).flatMap(({entry, offered}) => (offered && (entry.type === type)) ? [entry] : [])
    .sort((a, b) => a.name.localeCompare(b.name));
  if ( !entries.length ) {
    globals().ui.notifications.warn(noticeText(format("WILDPATH.LEVELUP.NoneToPick", {type: label})));
    return null;
  }
  const nameIn = ({name, flags}: IndexEntry) => {
    const book = flags?.wildpath?.source?.book;
    return (book && (entries.filter(other => other.name === name).length > 1)) ? `${name} (${book})` : name;
  };
  const form = await askForm({title: label, width: 420, watch: watchForm, ok: localize("WILDPATH.LEVELUP.Confirm"),
    content: `<div class="wildpath level-up"><fieldset><legend>${escape(label)}</legend><div class="level-up-pick"><select name="uuid" required aria-label="${
      escape(label)}"><option value=""></option>${entries.map(entry => `<option value="${escape(entry.uuid)}">${escape(nameIn(entry))}</option>`).join("")}</select>${
      infoButton(label, {select: "uuid"})}</div></fieldset></div><p class="level-up-missing" role="status"></p>`});
  const uuid = String(form?.get("uuid") ?? "");
  return uuid ? await globals().fromUuid(uuid) : null;
}

/**
 * The feats and subclasses the compendiums offer, those its creature meets the prerequisites of: with what this level
 * itself `granted` (a Fighting Style feat needs the feature its own level gives).
 */
async function compendiumOptions(item: LevelItem, totalLevel: number, actor: LevelActor, held: LevelItem[], granted: ReadonlySet<string>):
  Promise<Pick<View, "feats" | "subclasses" | "entries" | "allows" | "granted">> {
  const feats = new Map<string, IndexEntry>();
  const subclasses = new Map<string, IndexEntry>();
  const entries = new Map<string, IndexEntry>();
  const given: IndexEntry[] = [];
  let facts: Omit<PrerequisiteFacts, "level">;
  // A feat by its creature's level; a class option by the level its class reaches. Something it has, unless repeatable.
  const allows = (uuid: string, level: number) => {
    const entry = entries.get(uuid);
    return !unmetPrerequisites(entry?.flags?.wildpath?.prerequisites, {...facts, level},
      {identifier: entry?.flags?.wildpath?.source?.identifier ?? null}).length;
  };
  const categories = totalLevel >= 19 ? [...FEATS, "epicBoon"] : FEATS;
  for ( const {entry, offered} of await offeredEntries() ) {
    // What a level grants comes even from a source this world does not offer.
    if ( granted.has(entry.uuid) ) given.push(entry);
    if ( !offered ) continue;
    entries.set(entry.uuid, entry);
    // A feat converted into several Items (Chef's Actions) is one option, its Items taken together; by name, the
    // first package's wins (the SRD's Alert over the PHB's).
    if ( categories.includes(entry.flags?.wildpath?.source?.feat ?? "") ) {
      const name = entry.name.replace(/ \([^)]*\)$/, "");
      const known = feats.get(name);
      if ( !known ) feats.set(name, {...entry, name, uuids: [entry.uuid]});
      else if ( known.flags?.wildpath?.source?.id && (known.flags.wildpath.source.id === entry.flags?.wildpath?.source?.id)
        && (known.uuid.split(".Item.")[0] === entry.uuid.split(".Item.")[0]) ) known.uuids!.push(entry.uuid);
    }
    // One several classes may take is taken once: not again with another of its creature's classes.
    const taken = !!entry.system?.classIdentifiers?.length && held.some(other => (other.type === "subclass") && (other.name === entry.name)
      && ((other.system as {classIdentifier?: string}).classIdentifier !== item.system.identifier));
    if ( (entry.type === "subclass") && item.system.identifier && subclassClasses(entry.system).includes(item.system.identifier)
      && !taken && !subclasses.has(entry.name) ) subclasses.set(entry.name, entry);
  }
  facts = prerequisiteFacts(actor, [...held, ...given as unknown as LevelItem[]]);
  const byName = (a: IndexEntry, b: IndexEntry) => a.name.localeCompare(b.name);
  return {feats: [...feats.values()].filter(feat => allows(feat.uuid, totalLevel)).sort(byName), subclasses: [...subclasses.values()].sort(byName),
    entries, allows, granted: copiesOf(granted, entries)};
}

/** These compendium uuids, with every package's copy of the spells among them (a book's subclass gives the book's, while the SRD's is offered). */
function copiesOf(uuids: Iterable<string>, entries: View["entries"]): ReadonlySet<string> {
  const all = new Set(uuids);
  const spellId = (entry?: IndexEntry) => ((entry?.flags?.wildpath?.source?.type === "spell") ? entry.flags.wildpath.source.id : undefined);
  const ids = new Set([...all].map(uuid => spellId(entries.get(uuid))).filter(Boolean));
  return new Set([...all, ...[...entries.values()].filter(entry => ids.has(spellId(entry))).map(({uuid}) => uuid)]);
}

/** What each of these subclasses gives at `level` without asking, by its uuid. */
async function givenBy(subclasses: readonly IndexEntry[], level: number, entries: View["entries"]): Promise<View["gives"]> {
  return new Map(await Promise.all(subclasses.map(async ({uuid}) => {
    const document = await globals().fromUuid(uuid) as LevelItem | null;
    const grants = document ? stepsForLevel(document, level).flatMap(({kind, entry}) => (((kind === "grant") && !entry.optional) ? (entry.items ?? []) : [])) : [];
    return [uuid, [...copiesOf(grants, entries)]] as const;
  })));
}

/** An Item as spellSwapsOf reads it. */
type SwapSpell = LevelItem & {uuid: string};
type HeldItem = LevelItem & {_stats?: {compendiumSource?: string}; flags?: {wildpath?: {grantedBy?: string; replaced?: unknown; training?: string[]; increases?: Record<string, number> | null}};
  system: {active?: boolean; prepared?: boolean; definition?: {tags?: string[]}}};

/** The Items a creature keeps once `replacing` go, with all they gave, the training only those gave and what they added to its scores. */
function without(actor: LevelActor, replacing: readonly LevelItem[]): Pick<View, "items" | "freed" | "lost"> {
  const flagsOf = (entry: LevelItem) => (entry as HeldItem).flags?.wildpath;
  const all = actor.items.filter(() => true);
  const leaving = new Set(replacing.map(entry => entry.id));
  // A Set visits what is added while it is read: a species' feature, then that feature's own feat.
  for ( const id of leaving ) for ( const entry of all ) if ( flagsOf(entry)?.grantedBy === id ) leaving.add(entry.id);
  const items = all.filter(entry => !leaving.has(entry.id));
  const kept = new Set(items.flatMap(entry => flagsOf(entry)?.training ?? []));
  const gone = all.filter(entry => leaving.has(entry.id));
  return {items, lost: increasesOf(gone), freed: new Set(gone.flatMap(entry => flagsOf(entry)?.training ?? []).filter(key => !kept.has(key)))};
}

/**
 * Compendium Items onto the creature, with `changes`: by default, as given by `item` (they go when it goes). A spell its
 * player picked before (given by nothing) becomes the given one, always prepared, so it is not on the creature twice.
 * `record` learns which it makes and which it takes over, and is stored first (their ids are chosen here), so a level cut off
 * between the two leaves none behind; undone meanwhile, nothing is added. Without one, no class level's undoing takes back what was taken over.
 */
async function addItems(actor: LevelActor, uuids: string[], item: LevelItem, {changes, record=null}: {changes?: Data | undefined; record?: LevelRecord | null}={}) {
  const {foundry: {utils}, game} = globals();
  const given = {"flags.wildpath.grantedBy": item.id};
  const picked = changes ? [] : actor.items.filter(entry => {
    const {type, system, flags, _stats} = entry as HeldItem;
    return (type === "action") && (system.active !== false) && !!system.definition?.tags?.includes("spell")
      && !flags?.wildpath?.grantedBy && uuids.includes(_stats?.compendiumSource ?? "");
  }) as HeldItem[];
  const held = new Set(picked.map(spell => spell._stats?.compendiumSource));
  const found = await Promise.all(uuids.filter(uuid => !held.has(uuid)).map(async uuid => ({uuid, document: await globals().fromUuid(uuid)})));
  for ( const {uuid, document} of found ) if ( !document ) warnMissing(uuid);
  const documents = found.flatMap(({document}) => document ? [{document, _id: utils.randomID()}] : []);
  if ( record && (picked.length || documents.length) ) {
    record.adopted.push(...picked.map(spell => ({id: spell.id, prepared: spell.system.prepared !== false})));
    record.made.push(...documents.map(({_id}) => _id));
    if ( !await keepRecord(actor, record) ) return [];
  }
  for ( const spell of picked ) await spell.update({...given, "system.prepared": true});
  if ( !record && picked.length ) for ( const entry of actor.items.filter(({type}) => type === "class") ) {
    const levelUps = levelRecords(entry).map(level => ({...level, made: level.made.filter(id => !picked.some(spell => spell.id === id))}));
    if ( levelUps.length ) await entry.update({"flags.wildpath.levelUps": levelUps});
  }
  if ( !documents.length ) return [];
  // A subclass several classes may take follows the class it is taken with.
  const followed = ({type, system}: {type?: string; system?: unknown}): Data => {
    const {classIdentifiers} = system as {classIdentifiers?: string[]};
    if ( (type !== "subclass") || !classIdentifiers?.length || (item.type !== "class") || !item.system.identifier ) return {};
    const own = subclassFollowing(system as {classIdentifiers?: string[]}, item.system.identifier);
    return {"system.classIdentifier": own.classIdentifier, "system.classIdentifiers": own.classIdentifiers};
  };
  return await actor.createEmbeddedDocuments("Item", documents.map(({document, _id}) => ({...utils.mergeObject(game.items.fromCompendium(document),
    {...(changes ?? given), ...followed(document)}), _id})), {keepId: true});
}

/**
 * Apply `level` of a class (with its subclass's steps), or a species or background (level 0), to a creature: ask what
 * it asks (`confirm`: also when it asks nothing), then add its features, skills, training, ability increases, hit
 * points and Hit Die. A class's `levels` becomes `level`; when they changed while its window was open (a second window
 * for the same level), nothing is applied. A subclass whose window is closed still gives what it asks nothing for, as its
 * class has the level by then. What the Items `replacing` gave, which go once this is applied, can be chosen again.
 * `pools`: its pool maxima before a class just dropped came (poolMaxima); by default, those it has now.
 * Returns whether it was applied.
 */
export async function levelUp(actor: LevelActor, item: LevelItem, {level, confirm=true, nested=false, replacing=[], record=null, pools}: {level: number; confirm?: boolean;
  nested?: boolean; replacing?: readonly LevelItem[]; record?: LevelRecord | null; pools?: Record<string, number> | undefined}): Promise<boolean> {
  const {game} = globals();
  const classes = actor.items.filter(entry => entry.type === "class");
  const isClass = item.type === "class";
  if ( isClass && stillLevelling(actor) ) return false;
  const before = Number(item.system.levels) || 1;
  const original = isClass ? (classRecordsFromItems(classes)[classes.indexOf(item)]?.original ?? true) : true;
  const subclasses = isClass ? actor.items.filter(entry => (entry.type === "subclass")
    && ((entry.system as {classIdentifier?: string}).classIdentifier === item.system.identifier)) : [];
  const otherLevels = classes.filter(entry => entry !== item).reduce((sum, entry) => sum + (Number(entry.system.levels) || 0), 0);
  // A companion's levels come out of its master's limit (CompanionLimit): a player is stopped, the GM told.
  const over = isClass ? levellingProblems(actor, item, level) : [];
  if ( over.length ) globals().ui.notifications.warn(noticeText(format("WILDPATH.COMPANION.Limit.Over", {problems: over.join(" ")})));
  if ( over.length && !game.user?.isGM ) return false;
  const steps = stepsForLevel(item, level, {original, otherLevels, subclasses,
    origins: isClass ? actor.items.filter(entry => ORIGIN_TYPES.has(entry.type)) : []});
  const first = isClass && !otherLevels && (level === 1);
  const scores = Object.fromEntries(Object.entries(actor.system.abilities ?? {}).map(([key, ability]) => [key, Number(ability.value) || 10]));
  // A new class beside others: warn when either side's primary abilities fall short (2024), but do not block.
  if ( isClass && otherLevels && (level === 1) ) {
    const short = multiclassShortfalls(classes.map(entry => ({name: entry.name, ...(entry.system.primaryAbility ? {primaryAbility: entry.system.primaryAbility} : {})})), scores);
    if ( short.length ) globals().ui.notifications.warn(noticeText(format("WILDPATH.LEVELUP.Multiclass", {classes: short.join(", ")})));
  }
  const hitDie = Number(item.system.hitDie) || 8;
  const fortitude = actorAbilityModifier(actor, "fortitude") ?? 0;
  const rolled = isClass && !first && (game.settings.get("wildpath", "rollHitPoints") === true);
  const held = without(actor, replacing);
  const granted = new Set(steps.flatMap(step => ((step.kind === "grant") && !step.entry.optional) ? (step.entry.items ?? []) : []));
  const offered = await compendiumOptions(item, otherLevels + level, actor, held.items, granted);
  const view: View = {...held, ...offered,
    gives: steps.some(({kind}) => kind === "subclass") ? await givenBy(offered.subclasses, level, offered.entries) : new Map(),
    weapons: steps.flatMap(step => step.entry.grants ?? []).filter(key => key.startsWith("weapons:")).map(key => key.slice("weapons:".length)),
    hitPoints: isClass ? hitPointsLine(actor, item, {level, first, fortitude, earlier: otherLevels + level - 1, hitDie, rolled}) : null};
  const sections = steps.map((step, index) => stepHtml(step, index, actor, view)).join("");
  if ( !confirm && !/<(?:input|select)\b| data-empty>/u.test(sections) && !view.hitPoints ) return apply(actor, item, {level, steps, form: new FormData(), first, hitDie, fortitude, rolled, earlier: otherLevels + level - 1, replacing, record, pools});
  const content = `<div class="wildpath level-up">${view.hitPoints ? `<p class="level-up-hp">${escape(view.hitPoints)}</p>${
    steps.some(({kind}) => MAY_ADD_HEALTH.has(kind)) ? `<p class="hint">${localize("WILDPATH.LEVELUP.HitPointsMore")}</p>` : ""}` : ""}${
    sections || `<p>${localize("WILDPATH.LEVELUP.Nothing")}</p>`}</div><p class="level-up-missing" role="status"></p>`;
  const form = await askForm({title: isClass ? format("WILDPATH.LEVELUP.Title", {name: item.name, level}) : format("WILDPATH.LEVELUP.Origin", {name: item.name}),
    content, ok: localize("WILDPATH.LEVELUP.Confirm"), width: 520, watch: watchForm});
  if ( !form && !nested && (item.type !== "subclass") ) return false;
  if ( !form ) globals().ui.notifications.warn(noticeText(format("WILDPATH.LEVELUP.LeftOpen", {name: item.name})));
  if ( isClass && (level > before) && ((Number(item.system.levels) || 1) !== before) ) {
    globals().ui.notifications.warn(noticeText(format("WILDPATH.LEVELUP.LevelChanged", {name: item.name})));
    return false;
  }
  if ( isClass && stillLevelling(actor) ) return false;
  if ( isClass ) levelling.add(actor);
  try {
    return await apply(actor, item, {level, steps, form: form ?? new FormData(), first, hitDie, fortitude, rolled, earlier: otherLevels + level - 1, replacing, record, pools});
  } finally {
    if ( isClass ) levelling.delete(actor);
  }
}

/** The steps whose features or scores can raise the Hit Points beyond what the level itself gives. */
const MAY_ADD_HEALTH = new Set<LevelStep["kind"]>(["grant", "choice", "improvement", "subclass"]);

/**
 * The Hit Point base once a level that `gained` this much is taken. It counts one Fortitude modifier for every level
 * (`perLevelFortitude`): this level's. Levels gained with another are brought to it first, so the maximum (which counts the
 * current modifier) does not change by it.
 */
function healthBaseAfter({base, perLevelFortitude}: LevelActor["system"]["resources"]["health"],
  {first, fortitude, earlier, gained}: {first: boolean; fortitude: number; earlier: number; gained: number}) {
  const counted = Number.isInteger(perLevelFortitude) ? perLevelFortitude! : fortitude;
  return first ? gained : base + ((fortitude - counted) * Math.max(earlier, 0)) + gained;
}

/**
 * The Hit Point maximum before and after a class level, as the creature's own rules work it out on a copy (Dwarven Toughness
 * adds 1 a level), before what this level's own steps give. A first level has no before.
 */
function hitPointsLine(actor: LevelActor, item: LevelItem, {level, first, fortitude, earlier, hitDie, rolled}: {level: number; first: boolean;
  fortitude: number; earlier: number; hitDie: number; rolled: boolean}) {
  const {health} = actor.system.resources;
  const source = actor.toObject().items;
  const maximum = (levels: number, base: number, perLevelFortitude: number | null) => {
    const items = source.flatMap(entry => (entry._id !== item.id) ? [entry] : levels ? [{...entry, system: {...entry.system, levels}}] : []);
    return actor.clone({items, system: {classes: classRecordsFromItems(items), resources: {health: {base, perLevelFortitude}}}}, {keepId: true}).system.resources.health.max;
  };
  const gained = rolled ? fortitude : hitPointsForLevel({hitDie, first, fortitude});
  const after = maximum(level, healthBaseAfter(health, {first, fortitude, earlier, gained}), fortitude);
  if ( first ) return format("WILDPATH.LEVELUP.HitPointsFirst", {value: after});
  return format(`WILDPATH.LEVELUP.${rolled ? "HitPointsRolled" : "HitPoints"}`, {old: maximum(level - 1, health.base, health.perLevelFortitude ?? null), value: after, die: `d${hitDie}`});
}

/** The creatures whose class level is being applied: what it gives (a feature, a subclass) may still ask in windows of its own. */
const levelling = new WeakSet<LevelActor>();
/** Whether one more class level must wait for the last, whose record would lose it; its player is told. */
function stillLevelling(actor: LevelActor) {
  if ( !levelling.has(actor) ) return false;
  globals().ui.notifications.warn(noticeText(format("WILDPATH.LEVELUP.StillOpen", {name: actor.name})));
  return true;
}

/** Whether `entry` is what a class stores of `record`: not the same level undone and taken again on another client, which made other Items. */
const isStored = (entry: LevelRecord, record: LevelRecord) => (entry.order === record.order) && entry.made.every(id => record.made.includes(id));
/** The class that still has `record`: none once the level was undone on another client while a window or die was open. */
const classWith = (actor: LevelActor, record: LevelRecord) => actor.items.filter(entry => entry.type === "class")
  .find(entry => levelRecords(entry).some(stored => isStored(stored, record)));

/** Store a class level's `record` as it is by now, so a level cut off here can be undone. False once it was undone (classWith). */
async function keepRecord(actor: LevelActor, record: LevelRecord): Promise<boolean> {
  const owner = classWith(actor, record);
  // A copy: `record` still grows.
  await owner?.update({"flags.wildpath.levelUps": levelRecords(owner).map(entry => isStored(entry, record) ? structuredClone(record) : entry)});
  return !!owner;
}

/**
 * What the answered steps change, in order: the class's level, the creature, its new Items, then a subclass's own steps.
 * A class level records it all on the class, for undoLevel, from its first write and again once its Hit Points are stored
 * and before each window of what it gave; its Hit Points and scores beforehand too (`pending`), as they are another document's; `outer`: the record of the level that gave this Item. Once that level is undone meanwhile, nothing more is given.
 */
async function apply(actor: LevelActor, item: LevelItem, {level, steps, form, first, hitDie, fortitude, rolled, earlier, replacing, record: outer, pools: maxima=poolMaxima(actor)}: {level: number;
  steps: LevelStep[]; form: FormData; first: boolean; hitDie: number; fortitude: number; rolled: boolean; earlier: number;
  replacing: readonly LevelItem[]; record: LevelRecord | null; pools?: Record<string, number> | undefined}): Promise<boolean> {
  const record: LevelRecord | null = (item.type !== "class") ? outer : {level, order: 0, ...((level <= (Number(item.system.levels) || 1)) ? {dropped: true} : {}),
    made: [], adopted: [], replaced: [], owners: {},
    // Until its Hit Points are stored, the base counts the modifier it did.
    health: {value: 0, gained: 0, counted: actor.system.resources.health.perLevelFortitude ?? fortitude, before: actor.system.resources.health.perLevelFortitude ?? null}, pools: []};
  const note = (owner: LevelItem) => {
    const {training=[], increases=null} = (owner as HeldItem).flags?.wildpath ?? {};
    if ( record ) record.owners[owner.id] ??= {training: [...training], increases: increases && {...increases}};
  };
  // Its record is stored as it is by now, or its level was undone meanwhile: nothing more is given, and its player is told once.
  const undone = async () => {
    if ( !record || await keepRecord(actor, record) ) return false;
    if ( item.type === "class" ) globals().ui.notifications.warn(noticeText(format("WILDPATH.LEVELUP.UndoneMeanwhile", {name: actor.name})));
    return true;
  };
  const picked = (name: string) => form.getAll(name).map(String).filter(Boolean);
  const uuids: string[] = [];
  // What each step's Item gives (its picks too), recorded on that Item (`flags.wildpath.training`), not on the creature.
  const traits = new Map<LevelItem, string[]>();
  // As they are without what it replaces, whose increases go when it is deleted.
  const {lost} = without(actor, replacing);
  const abilities = Object.fromEntries(Object.entries(actor.system.abilities ?? {}).map(([key, ability]) => [key, {value: storedScore(ability) - (lost[key] ?? 0)}]));
  // What each step's Item really adds to them (`flags.wildpath.increases`), taken off when that Item is deleted.
  const increases = new Map<LevelItem, Record<string, number>>();
  let size: string | null = null;
  let subclass: string | null = null;
  const replaced: Array<{id: string; by: string[]}> = [];
  const replace = (name: string, by: string[]) => {
    for ( const id of picked(`${name}.replace`)[0]?.split(",") ?? [] ) replaced.push({id, by});
  };
  // A class's own cantrips and spells, each option its Items' uuids comma-joined.
  const learned: Record<string, string[]> = {cantrips: [], spells: []};
  // What a species' or background's step grants is that Item's (`grantedBy`), not the class level's that reached it.
  const originGrants = new Map<LevelItem, string[]>();
  const coins: Record<string, number> = {};
  const equipment: Array<{uuid: string; count: number}> = [];
  for ( const [index, {kind, entry, source}] of steps.entries() ) {
    const name = `s${index}`;
    const owner = source as LevelItem | undefined;
    const into = (owner && ORIGIN_TYPES.has(owner.type)) ? (originGrants.get(owner) ?? originGrants.set(owner, []).get(owner)!) : uuids;
    if ( kind === "grant" ) into.push(...(entry.optional ? picked(name) : (entry.items ?? [])));
    else if ( kind === "choice" ) {
      // A grouped option is its Items' uuids, comma-joined (a spell's, a rune's); so is one it replaces (their ids).
      const chosen = picked(name).flatMap(value => value.split(","));
      into.push(...chosen);
      replace(name, chosen);
    }
    else if ( learned[kind] ) {
      learned[kind]!.push(...picked(name));
      replace(name, picked(name).flatMap(value => value.split(",")));
    }
    else if ( kind === "trait" ) {
      const owner = (source as LevelItem | undefined) ?? item;
      traits.set(owner, [...(traits.get(owner) ?? []), ...(entry.grants ?? []), ...(entry.choices ?? []).flatMap((_choice, at) => picked(`${name}.${at}`))]);
    }
    else if ( kind === "improvement" ) {
      const before = Object.entries(abilities).map(([ability, {value}]) => [ability, value] as const);
      for ( const [ability, value] of Object.entries(entry.fixed ?? {}) ) {
        if ( abilities[ability] ) abilities[ability].value = Math.max(abilities[ability].value, Math.min(abilities[ability].value + value, entry.max ?? 20));
      }
      const feat = picked(`${name}.feat`)[0];
      if ( feat ) uuids.push(...feat.split(","));
      else {
        const chosen = Object.fromEntries((entry.abilities ?? []).map(ability => [ability, Number(form.get(`${name}.${ability}`)) || 0]));
        for ( const [path, value] of Object.entries(improvementUpdates(chosen, {abilities}, {cap: entry.cap ?? 2, points: entry.points ?? 0, max: entry.max ?? 20})) ) {
          const ability = abilities[path.split(".")[2] ?? ""];
          if ( ability ) ability.value = Number(value);
        }
      }
      const added = increases.get(owner ?? item) ?? {};
      for ( const [ability, value] of before ) {
        const more = abilities[ability]!.value - value;
        if ( more ) added[ability] = (added[ability] ?? 0) + more;
      }
      increases.set(owner ?? item, added);
    } else if ( kind === "subclass" ) subclass = picked(name)[0] ?? null;
    else if ( kind === "size" ) size = picked(name)[0] ?? entry.sizes?.[0] ?? null;
    else if ( kind === "equipment" ) {
      const at = picked(name)[0];
      const option = entry.options?.[Number(at)];
      for ( const [coin, count] of Object.entries(option?.coins ?? {}) ) coins[coin] = (coins[coin] ?? 0) + count;
      for ( const [pick, {uuids: [first, ...others], count=1}] of (option?.items ?? []).entries() ) {
        const uuid = others.length ? picked(`${name}.${at}.${pick}`)[0] : first;
        if ( uuid ) equipment.push({uuid, count});
      }
    }
  }
  for ( const [owner, keys] of traits ) if ( keys.length ) note(owner);
  for ( const owner of increases.keys() ) note(owner);
  record?.replaced.push(...replaced.map(({id}) => id));
  // Before anything waits (its dice), so another window open for this level is refused, and a reload leaves an Undo.
  if ( record && (item.type === "class") ) {
    record.order = 1 + Math.max(0, ...actor.items.filter(entry => entry.type === "class").flatMap(entry => levelRecords(entry)).map(({order}) => order));
    await item.update({...((level > (Number(item.system.levels) || 1)) ? {"system.levels": level} : {}),
      "flags.wildpath.levelUps": [...levelRecords(item, level), structuredClone(record)]});
  } else if ( await undone() ) return true;
  for ( const [owner, keys] of traits ) {
    const known = ((owner as {flags?: {wildpath?: {training?: string[]}}}).flags?.wildpath?.training) ?? [];
    if ( !keys.length ) continue;
    await owner.update({"flags.wildpath.training": [...new Set([...known, ...keys])]});
  }
  const updates: Data = {...Object.fromEntries(Object.entries(abilities)
    .map(([key, ability]) => [key, ability.value + (lost[key] ?? 0)] as const)
    .filter(([key, value]) => value !== storedScore(actor.system.abilities?.[key]))
    .map(([key, value]) => [`system.abilities.${key}.value`, value]))};
  let gainedHealth: LevelRecord["health"] | null = null;
  const footprint = size ? TOKEN_SIZES[size] : undefined;
  if ( footprint ) Object.assign(updates, {"prototypeToken.width": footprint, "prototypeToken.height": footprint});
  if ( item.type === "class" ) {
    let gained = hitPointsForLevel({hitDie, first, fortitude});
    // Rolled with the table's dice (physical dice typed); closed unrolled, the fixed Hit Points stand.
    const flavor = format("WILDPATH.LEVELUP.HitPointsRoll", {name: actor.name, class: item.name, level});
    const shown = rolled ? await requestShownDice(`1d${hitDie}`, {title: flavor}) : null;
    // Undone on another client while the die was open.
    if ( rolled && await undone() ) return true;
    if ( shown ) {
      await shown.roll.toMessage({flavor: escape(flavor)});
      gained = Math.max(1, shown.result.total + fortitude);
    }
    const health = actor.system.resources.health;
    updates["system.resources.health.base"] = healthBaseAfter(health, {first, fortitude, earlier, gained});
    updates["system.resources.health.value"] = first ? gained : health.value + gained;
    gainedHealth = {...record!.health, counted: fortitude, gained: first ? gained - health.base : gained,
      value: Number(updates["system.resources.health.value"]) - health.value};
    updates["system.resources.health.perLevelFortitude"] = fortitude;
  }
  const raised = new Map([...increases].map(([owner, added]) => {
    const known = increasesOf([owner]);
    return [owner, {...known, ...Object.fromEntries(Object.entries(added).map(([key, value]) => [key, (known[key] ?? 0) + value]))}];
  }));
  // Told before they are written, with the id that comes with them, by its `order` so a later level keeps it: cut off here, Undo knows whether they were.
  if ( record && Object.keys(updates).length ) {
    record.pending = {id: globals().foundry.utils.randomID(), ...(gainedHealth ? {health: gainedHealth} : {}),
      increases: Object.fromEntries([...raised].map(([owner, value]) => [owner.id, value]))};
    if ( await undone() ) return true;
    updates[`flags.wildpath.levelWrite.${record.order}`] = record.pending.id;
  }
  // Its Hit Points raised with its maximum are no healing (WildPathActor#receiveHealing).
  await actor.update(updates, {wildpath: {notHealing: true}});
  if ( gainedHealth ) record!.health = gainedHealth;
  if ( (item.type === "class") && await undone() ) return true;
  for ( const [owner, value] of raised ) await owner.update({"flags.wildpath.increases": value});
  // Stored again with the next write of the record; until then it says the same as the Items.
  delete record?.pending;
  if ( footprint ) await Promise.all(actor.getActiveTokens(false, true).map(token => token.update({width: footprint, height: footprint})));
  // What it replaced stays, inactive, as its history: its rules, training and Actions stop (it can be switched back). Before
  // the new ones come, so a replaced spell leaves its place among the prepared ones.
  for ( const {id, by} of replaced ) await actor.items.get?.(id)?.update({"system.active": false,
    "flags.wildpath.replaced": {atLevel: level, by}});
  const added = [...await addItems(actor, uuids, item, {record})];
  // Not `grantedBy` its class: a spell something gave is always prepared, and these count against what it prepares. Those
  // past that number (a Wizard's spellbook) arrive unprepared.
  if ( learned.cantrips!.length || learned.spells!.length ) {
    const items = actor.items.filter(() => true);
    const limit = preparedSpellLimit(items.filter(entry => entry.type === "class"), items);
    const room = (limit === null) ? learned.spells!.length : Math.max(limit - preparedSpellCount(items as unknown as Parameters<typeof preparedSpellCount>[0]), 0);
    const uuidsOf = (options: string[]) => options.flatMap(value => value.split(","));
    await addItems(actor, uuidsOf([...learned.cantrips!, ...learned.spells!.slice(0, room)]), item, {changes: {}, record});
    await addItems(actor, uuidsOf(learned.spells!.slice(room)), item, {changes: {"system.prepared": false}, record});
  }
  for ( const [owner, list] of originGrants ) {
    // What its species already gave at that level (a class removed and taken again, or levels lowered) is not given twice.
    const had = new Set(actor.items.filter(entry => (entry as {flags?: {wildpath?: {grantedBy?: string}}}).flags?.wildpath?.grantedBy === owner.id)
      .map(entry => (entry as {_stats?: {compendiumSource?: string}})._stats?.compendiumSource).filter(Boolean));
    added.push(...await addItems(actor, list.filter(uuid => !had.has(uuid)), owner, {record}));
  }
  // A feat that gives choices of its own (Eldritch Adept) asks them now, as its own level 0.
  for ( const created of added ) if ( (created.type === "feature") && (created.system.advancement ?? []).length ) {
    if ( await undone() ) return true;
    await levelUp(actor, created, {level: 0, confirm: false, nested: true, replacing, record});
  }
  if ( subclass ) {
    const [created] = await addItems(actor, [subclass], item, {record});
    if ( await undone() ) return true;
    if ( created ) await levelUp(actor, created, {level, confirm: false, record});
  }
  // It may ask too (Circle of the Land).
  if ( await undone() ) return true;
  await levelChoiceGrants(actor);
  if ( record && (item.type === "class") ) {
    // Once the Actor has stored what the level and all it gave make of it, so this write isn't stale: one more Hit Die to
    // spend, its new spell slots, its features' new uses.
    await actor.recordsSettled?.();
    const {pools, added: more} = raisedPools(actor.toObject(true).system.pools, maxima, poolMaxima(actor));
    record.pools = more;
    if ( more.length && classWith(actor, record) ) await actor.update({"system.pools": pools});
    if ( await undone() ) return true;
  }
  // Its own from now on, not `grantedBy` its class: it stays when the class goes, and can be handed over.
  for ( const {uuid, count} of equipment ) {
    const document = await globals().fromUuid(uuid);
    if ( !document ) {
      warnMissing(uuid);
      continue;
    }
    // A weapon is an Action with no quantity: two Light ones come as two, one for each hand (withAttackOpenings).
    const {attack} = (document as {system?: {definition?: {attack?: {weapon?: unknown; properties?: string[]}}}}).system?.definition ?? {};
    const pair = (count >= 2) && attack?.weapon && (attack.properties ?? []).includes("light");
    for ( let given = 0; given < (pair ? 2 : 1); given++ ) {
      for ( const made of await giveItem(actor, document, count) as LevelItem[] ) if ( wearsAtOnce(actor, made) ) await made.update({"system.active": true});
    }
  }
  // Last, as Undo leaves them: a level cut off before this and taken again adds them once.
  if ( Object.keys(coins).length ) await actor.update(Object.fromEntries(Object.entries(coins)
    .map(([coin, count]) => [`system.currency.${coin}`, (Number(actor.system.currency?.[coin]) || 0) + count])));
  return true;
}

/**
 * Whether starting equipment is put on as it is given: armor or a Shield its creature is trained with, while it wears none
 * of that kind (body armor, a Shield) and is in no fight, where putting it on takes time (donningOf).
 */
function wearsAtOnce(actor: LevelActor, item: LevelItem): boolean {
  const armorOf = (entry: LevelItem) => ((entry.type === "gear") ? (entry.system as {armor?: string}).armor : "") || "";
  const armor = armorOf(item);
  const worn = actor.items.filter(entry => isActive(entry) && !!armorOf(entry) && ((armorOf(entry) === "shield") === (armor === "shield")));
  return !!armor && !worn.length && !!actor.system.training?.armor?.includes(armor) && !donningOf(item, actor);
}

/**
 * Take back a class's last level (undoableLevel), once its player confirms. The creature is as before it, but keeps its
 * starting equipment and coins; full Hit Points stay full, others lose what the level added. A class that came with that
 * level goes. Returns whether it was undone.
 */
export async function undoLevel(actor: LevelActor, item: LevelItem): Promise<boolean> {
  const all = () => actor.items.filter(() => true);
  const shown = undoableLevel(item, all());
  if ( !shown || stillLevelling(actor) ) return false;
  const names = {name: item.name, level: shown.level};
  const yes = await globals().foundry.applications.api.DialogV2.confirm({classes: ["wildpath", "themed", "theme-light"],
    window: {title: format("WILDPATH.LEVELUP.Undo", names)}, rejectClose: false,
    content: ["UndoText", ...(shown.dropped ? ["UndoClass"] : [])].map(key => `<p>${escape(format(`WILDPATH.LEVELUP.${key}`, names))}</p>`).join("")});
  if ( !yes ) return false;
  const record = undoableLevel(item, all());
  if ( record?.level !== shown.level ) {
    globals().ui.notifications.warn(noticeText(format("WILDPATH.LEVELUP.LevelChanged", {name: item.name})));
    return false;
  }
  const {value, max=value} = actor.system.resources.health;
  const levels = all().reduce((sum, entry) => sum + ((entry.type === "class") ? (Number(entry.system.levels) || 0) : 0), 0);
  // First, so a second window's undo finds nothing left to take back.
  await item.update({"flags.wildpath.levelUps": levelRecords(item, record.level), ...(record.dropped ? {} : {"system.levels": record.level - 1})});
  const held = new Map(all().map(entry => [entry.id, entry]));
  const gone = new Set([...record.made, ...(record.dropped ? [item.id] : [])].filter(id => held.has(id)));
  // Its player's own again before what took it over goes, and takes along what it gave.
  for ( const {id, prepared} of record.adopted ) await held.get(id)?.update({"flags.wildpath.grantedBy": null, "system.prepared": prepared});
  for ( const id of record.replaced ) await held.get(id)?.update({"system.active": true, "flags.wildpath.replaced": null});
  // An Item that goes takes its increases off the scores itself (WildPathActor#syncItemRecords).
  const lost: Record<string, number> = {};
  // Cut off as its Hit Points and scores were written: they count only when the creature has them.
  const landed = (record.pending && (record.pending.id === actor.flags?.wildpath?.levelWrite?.[record.order])) ? record.pending : null;
  for ( const [id, earlier] of Object.entries(record.owners) ) {
    const owner = held.get(id);
    if ( !owner ) continue;
    const had = increasesOf([gone.has(id) ? owner : {flags: {wildpath: earlier}}]);
    const has = landed?.increases[id] ?? increasesOf([owner]);
    for ( const [ability, points] of Object.entries(has) ) lost[ability] = (lost[ability] ?? 0) + points - (had[ability] ?? 0);
    if ( gone.has(id) ) continue;
    // An update merges objects, so an ability it had none of is set to 0.
    await owner.update({"flags.wildpath.training": earlier.training, "flags.wildpath.increases": earlier.increases
      && Object.fromEntries(Object.keys(has).map(ability => [ability, had[ability] ?? 0]))});
  }
  if ( gone.size ) await actor.deleteEmbeddedDocuments("Item", [...gone]);
  await levelChoiceGrants(actor, {ask: false});
  await actor.recordsSettled?.();
  const {health} = actor.system.resources;
  const {gained, counted, before, value: added} = landed?.health ?? record.health;
  const updates: Data = {...Object.fromEntries(Object.entries(lost).filter(([key, points]) => points && actor.system.abilities?.[key])
    .map(([key, points]) => [`system.abilities.${key}.value`, Math.max(storedScore(actor.system.abilities![key]) - points, 0)])),
    // The maximum falls by this level's alone: the levels left (a class may have been deleted since) count the modifier from before.
    "system.resources.health.base": health.base - gained + counted + ((before ?? counted) * (levels - 1)) - ((health.perLevelFortitude ?? counted) * levels),
    "system.resources.health.perLevelFortitude": before};
  const pools = actor.toObject(true).system.pools;
  for ( const {id, value: more} of record.pools ?? [{id: hitDiePoolId(Number(item.system.hitDie) || 8), value: 1}] ) {
    const pool = pools.find(entry => entry.id === id);
    if ( !pool ) continue;
    pool.value = Math.max(pool.value - more, 0);
    updates["system.pools"] = pools;
  }
  await actor.update(updates, {wildpath: {notHealing: true}});
  // The maximum is known now; no one goes down by this.
  const most = actor.system.resources.health.max ?? value;
  if ( value > 0 ) await actor.update({"system.resources.health.value": (value >= max) ? most : Math.min(Math.max(value - added, 1), most)},
    {wildpath: {notHealing: true}});
  return true;
}

/**
 * What a Long Rest lets a creature change, asked from its sheet's button: which of its picks (restSwapsOf: 2024 Weapon Mastery) and which of its classes'
 * cantrips and prepared spells (spellSwapsOf), the present ones ticked. A spell no longer prepared stays, unprepared; a
 * replaced cantrip stays, switched off.
 * Keeping them, or closing the window, changes nothing. No window, but a notice, when nothing else can be picked. A window
 * still open from an earlier press closes; one answered on another client first leaves this one's answer unused, with a warning.
 */
export async function changeRestPicks(actor: LevelActor): Promise<void> {
  const {foundry: {applications: {instances}}, CONFIG: {WILDPATH}, ui} = globals();
  const id = `wildpath-rest-picks-${actor.uuid.replaceAll(".", "-")}`;
  await instances.get(id)?.close();
  const swaps = restSwapsOf(actor.items.filter(() => true) as HeldItem[], {skills: Object.keys(WILDPATH.SKILLS)}).map(swap => ({...swap,
    options: swap.options.filter(key => !hasTrait(key, actor.system) && canMaster(key, actor, []))})).filter(swap => swap.options.length);
  const spells = spellSwapsOf(actor.items.filter(() => true) as unknown as SwapSpell[]);
  const entries = new Map((await offeredEntries()).filter(({offered}) => offered).map(({entry}) => [entry.uuid, entry]));
  const has = new Set(actor.items.filter(isActive).map(sourceOf));
  const heldOption = ({items, name: label, level}: OwnSpell<SwapSpell>, checked: boolean): SpellOption => ({value: items.map(({id}) => id).join(","), label, level, checked,
    uuids: items.map(({uuid}) => uuid).join(",")});
  const spellSections = spells.map(({owner, kind, picked, held, pool, count, changes}, index) => {
    const options = [...picked.map(spell => heldOption(spell, true)), ...held.map(spell => heldOption(spell, false)),
      ...(pool ? spellChoiceOptions(entries.values(), pool, has) : [])].sort((a, b) => (a.level - b.level) || a.label.localeCompare(b.label));
    if ( options.length === picked.length ) return "";
    return `<fieldset data-count="${count}" data-swaps="${changes}" data-min="${picked.length}" data-optional><legend>${escape(owner.name)}: ${
      localize(`WILDPATH.LEVELUP.Step.${kind}`)}</legend><p class="hint">${format("WILDPATH.REST.SwapSpells", {count, swaps: changes})}${CHOSEN}</p>${
      spellBoxes(options, `spells${index}`, kind === "spells")}</fieldset>`;
  }).join("");
  if ( !swaps.length && !spellSections ) return ui.notifications.warn(noticeText(format("WILDPATH.REST.SwapNothing", {name: actor.name})));
  const sections = swaps.map(({feature, owner, picked, options, count}, index) => `<fieldset data-count="${picked.length}" data-swaps="${count}"><legend>${
    escape((owner === feature) ? feature.name : `${feature.name} (${owner.name})`)}</legend><p class="hint">${
    format("WILDPATH.REST.Swap", {count: picked.length, swaps: count})}${CHOSEN}</p>${[...picked, ...options].map(key => ({key, label: traitLabel(key, {kindless: true})}))
    .sort((a, b) => a.label.localeCompare(b.label)).map(({key, label}) => checkbox(`s${index}`, key, label, {checked: picked.includes(key), uuids: weaponOf(key, entries)})).join("")}</fieldset>`).join("");
  const form = await askForm({title: format("WILDPATH.REST.SwapTitle", {name: actor.name}), id, width: 520, watch: watchForm, ok: localize("WILDPATH.REST.Change"),
    content: `<div class="wildpath level-up">${sections}${spellSections}</div><p class="level-up-missing" role="status"></p>`,
    // Keep first: Enter in a checkbox presses a form's first button.
    before: [{action: "keep", label: localize("WILDPATH.REST.Keep"), default: true}]});
  if ( !form ) return;
  for ( const [index, {owner, picked}] of swaps.entries() ) {
    const keys = form.getAll(`s${index}`).map(String);
    if ( keys.every(key => picked.includes(key)) ) continue;
    // What it has now, as a level may have been gained while the window was open.
    const now = owner.flags?.wildpath?.training ?? [];
    if ( !picked.every(key => now.includes(key)) ) {
      ui.notifications.warn(noticeText(format("WILDPATH.REST.SwapStale", {name: actor.name})));
      continue;
    }
    await owner.update({"flags.wildpath.training": [...new Set([...now.filter(key => !picked.includes(key)), ...keys])]});
  }
  for ( const [index, {owner, kind, picked}] of spells.entries() ) {
    const values = form.getAll(`spells${index}`).map(String);
    const valueOf = ({items}: OwnSpell<SwapSpell>) => items.map(({id}) => id).join(",");
    const dropped = picked.filter(spell => !values.includes(valueOf(spell)));
    const chosen = values.filter(value => !picked.some(spell => valueOf(spell) === value)).flatMap(value => value.split(","));
    if ( !spellSections.includes(`name="spells${index}"`) || (!dropped.length && !chosen.length) ) continue;
    const held = new Map(actor.items.filter(() => true).map(item => [item.id, item as HeldItem]));
    if ( !picked.every(({items}) => items.every(({id}) => held.has(id) && isActive(held.get(id)!) && ((kind === "cantrips") || (held.get(id)!.system.prepared !== false)))) ) {
      ui.notifications.warn(noticeText(format("WILDPATH.REST.SwapStale", {name: actor.name})));
      continue;
    }
    for ( const {id} of dropped.flatMap(({items}) => items) ) await held.get(id)!.update((kind === "cantrips")
      ? {"system.active": false, "flags.wildpath.replaced": {atLevel: Number(owner.system.levels) || 1, by: chosen}} : {"system.prepared": false});
    // One it has is prepared again, or a cantrip replaced before switched on again; the rest come from the compendiums.
    const again = [...held.values()].filter(item => chosen.includes(item.id)
      || (!isActive(item) && !!item.flags?.wildpath?.replaced && !item.flags.wildpath.grantedBy && chosen.includes(sourceOf(item))));
    for ( const item of again ) await item.update({"system.active": true, "system.prepared": true, "flags.wildpath.replaced": null});
    const known = new Set(again.flatMap(item => [item.id, sourceOf(item)]));
    const made = await addItems(actor, chosen.filter(value => !known.has(value)), owner as unknown as LevelItem, {changes: {}});
    // A cantrip in place of one a level gave goes with that level when it is undone.
    const gone = new Set(dropped.flatMap(({items}) => items.map(({id}) => id)));
    const levelUps = levelRecords(owner);
    const record = (kind === "cantrips") && made.length ? levelUps.find(level => level.made.some(id => gone.has(id))) : null;
    if ( record ) await owner.update({"flags.wildpath.levelUps": levelUps.map(level => (level !== record) ? level : {...level, made: [...level.made, ...made.map(({id}) => id)]})});
  }
}

interface GrantRule {data?: {action?: {label?: string; grantItems?: {choiceId: string; options?: Data};
  configuration?: Array<{id: string; label?: string; options?: Array<{label?: string; value: string}>}>}}}
type GrantOwner = LevelItem & {flags?: {wildpath?: {grantChoice?: Record<string, string>}}; system: {active?: boolean; ruleElements?: GrantRule[]}};

/**
 * A feature whose choice gives Items by class level (`grantItems`: Circle of the Land Spells, chosen again at each Long
 * Rest) has the rows of its kept choice up to its class's level; one just added is asked its choice now (`ask`).
 */
async function levelChoiceGrants(actor: LevelActor, {ask=true}={}) {
  await actor.recordsSettled?.();
  for ( const owner of actor.items.filter(entry => (entry as GrantOwner).system.active !== false) as GrantOwner[] ) {
    for ( const action of (owner.system.ruleElements ?? []).map(rule => rule?.data?.action) ) {
      const spec = action?.grantItems;
      // One that gives a batch as it is used gives nothing at a level.
      if ( !spec || isBatchGrant(spec) ) continue;
      let value = owner.flags?.wildpath?.grantChoice?.[spec.choiceId] ?? null;
      if ( !value && !ask ) continue;
      if ( !value ) {
        const choice = action.configuration?.find(entry => entry.id === spec.choiceId);
        const options = (choice?.options ?? []).map(option => `<option value="${escape(option.value)}">${escape(option.label ?? option.value)}</option>`).join("");
        const form = await askForm({title: format("WILDPATH.LEVELUP.Origin", {name: action.label ?? owner.name}), width: 400, ok: localize("WILDPATH.LEVELUP.Confirm"),
          content: `<div class="wildpath level-up"><label>${escape(choice?.label ?? "")} <select name="value">${options}</select></label></div>`});
        value = String(form?.get("value") ?? "");
        // Gone when its level was undone on another client while this was open.
        if ( !value || !actor.items.filter(entry => entry === owner).length ) continue;
        await owner.update({[`flags.wildpath.grantChoice.${spec.choiceId}`]: value});
      }
      await grantItemsFor(actor, owner, spec, value);
    }
  }
}
