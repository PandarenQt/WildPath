import {
  CHAT_OUTCOME_KEYS,
  chatVisibilityForMode,
  createResolutionCardViewModel,
  type PublicResolutionResult,
  type RollLabel
} from "../helpers/chat-card-view-model.mjs";
import {damageTypeLabel} from "../helpers/damage-type-label.mjs";
import {needsImmuneStatus} from "../helpers/effect-sources.mjs";
import {hiddenSpeaker, isUnnamed} from "../helpers/entity-refs.mjs";
import {rollDetailsHtml, type RollDetails} from "../helpers/roll-details.mjs";

export const RESOLUTION_CARD_TEMPLATE = "systems/wildpath/templates/chat/resolution-card.hbs";

interface FoundryRoll {
  render(options?: {flavor?: string | undefined}): Promise<string>;
  toJSON(): unknown;
}

interface ChatMessageClass {
  create(data: Record<string, unknown>): Promise<unknown>;
  getSpeaker(options: {actor?: unknown; token?: unknown}): unknown;
}

interface RollClass {
  fromData(data: unknown): FoundryRoll;
}

type RenderTemplate = (path: string, data: object) => Promise<string>;

interface GameLike {
  readonly users?: Iterable<{readonly id?: string | null; readonly isGM?: boolean}> | null;
  readonly i18n?: {has(key: string): boolean; localize(key: string): string; format(key: string, data: Record<string, string>): string} | null;
}

/**
 * A roll's label in words ("Fire damage", "Less damage", "Attack", "Precision Attack (new total 12)"), or undefined
 * (Foundry then shows none). The card's roll flavour, and the physical-dice prompt's title.
 */
export function rollFlavor(label: RollLabel | null | undefined, i18n: GameLike["i18n"]) {
  if ( !label || !i18n ) return undefined;
  // A fixed amount of extra damage, by its item or effect ("Bludgeoning damage (Mace of Smiting)").
  if ( label.name && label.damageType ) return i18n.format(label.key, {name: label.name, type: damageTypeLabel(label.damageType, i18n)});
  if ( label.name ) return Number.isFinite(label.total) ? i18n.format(label.key, {name: label.name, total: String(label.total)})
    : label.name;
  if ( label.creature ) return i18n.format("WILDPATH.CHAT.Roll.By", {name: label.creature, roll: i18n.localize(label.key)});
  if ( !label.damageType ) return i18n.localize(label.key);
  return i18n.format("WILDPATH.CHAT.Roll.TypedDamage", {type: damageTypeLabel(label.damageType, i18n)});
}

/** The words of a card's HTML, its text escaped as Foundry's templates escape it. */
export const rollWords = (i18n: GameLike["i18n"]) => ({localize: (key: string) => i18n?.localize(key) ?? key,
  format: (key: string, data: Record<string, string>) => i18n?.format(key, data) ?? key,
  escape: (globalThis as unknown as {foundry: {utils: {escapeHTML(text: string): string}}}).foundry.utils.escapeHTML});

/** What the action coordinator passes to its `publishResult` port. */
export interface PublishedResolution {
  readonly resolutionId: string;
  readonly initiatorUserId: string | null;
  readonly messageMode: string | null;
  readonly actor: unknown;
  readonly action: unknown;
  readonly result: PublicResolutionResult;
}

/**
 * Posts one chat card per completed Action, from the authority's client. The content comes only from
 * the public result projection with the rolls its readers may see (`projectResolutionResultForCard`); `author` is the
 * initiator (a GM may author for another user), and the initiator's message mode decides the whisper recipients. Those
 * Foundry rolls are rendered into the card and attached as `rolls`, so dice animation modules see them.
 */
export function createFoundryV14ChatCardAdapter({
  ChatMessage=null,
  Roll=null,
  renderTemplate=null,
  game=null
}: {
  ChatMessage?: ChatMessageClass | null;
  Roll?: RollClass | null;
  renderTemplate?: RenderTemplate | null;
  game?: GameLike | null;
}={}) {
  return async function publishResult({resolutionId, initiatorUserId, messageMode, actor, action, result}: PublishedResolution) {
    if ( !action || result?.status !== "completed" ) return {ok: true, posted: false};
    // One that only has its creature repeat a save rolled nothing itself: that save's own card follows.
    if ( (action as {system?: {definition?: {ends?: {instead?: {repeatSave?: unknown}}}}}).system?.definition?.ends?.instead?.repeatSave
      && !result.rolls?.length ) return {ok: true, posted: false};
    const foundry = foundryGlobals({ChatMessage, Roll, renderTemplate, game});
    const conditions = (globalThis as {CONFIG?: {WILDPATH?: {CONDITIONS?: Record<string, {name?: string}>}}}).CONFIG?.WILDPATH?.CONDITIONS ?? {};
    const shown = createResolutionCardViewModel(result, {conditionNames: Object.fromEntries(Object.entries(conditions)
      .flatMap(([id, condition]) => (condition?.name ? [[id, condition.name]] : [])))});
    // A condition its target is immune to was never given ("Immune" floats over it instead), nor an effect that lasts only
    // while it has one (needsImmuneStatus); one immune only to some givers (ConditionImmunity's `from`) is judged on the
    // acting creature, which gave it.
    const rows = (action as {system?: {definition?: {effects?: {name?: string}[]}}}).system?.definition?.effects ?? [];
    const view = {...shown, targets: shown.targets.map(target => {
      if ( !target.uuid ) return withoutPools(target);
      const document = (globalThis as {fromUuidSync?(uuid: string): unknown}).fromUuidSync?.(target.uuid) as {actor?: ImmuneActor; hidden?: boolean; unseen?: boolean} | null;
      // An area's targets come from the Tokens in it, names and all: a hidden one is not named to the table.
      const unnamed = isUnnamed(document);
      const {name, uuid} = unnamed ? {name: null, uuid: null} : target;
      const creature = (document?.actor ?? document) as (ImmuneActor & PooledActor) | null;
      const read = unnamed ? withoutPools(target) : target.pools ? {...target, pools: namedPools(target.pools, creature)} : target;
      if ( !target.effects?.length ) return {...read, name, uuid};
      const immune = creature?.getConditionImmunities?.(actor, {giving: true}) ?? [];
      return {...read, name, uuid, effects: target.effects.filter(effect => effect.removed || (effect.conditionId ? !immune.includes(effect.conditionId)
        : !rows.some(row => (row.name === effect.label) && needsImmuneStatus(row, immune))))};
    })};
    const rolls = view.rolls.map(data => foundry.Roll.fromData(data));
    const detailsHtml = (details: RollDetails | null | undefined, total: unknown) => (details ? rollDetailsHtml(details, rollWords(foundry.game?.i18n),
      Number.isFinite(total) ? total as number : null) : "");
    const rollHtml = (await Promise.all(rolls.map((roll, index) => roll.render({flavor: rollFlavor(view.rollLabels[index], foundry.game?.i18n)}))))
      .map((html, index) => `${html}${detailsHtml(view.rollDetails?.[index], view.rolls[index]?.total)}`).join("");
    const actionImg = typeof (action as {img?: unknown}).img === "string" ? (action as {img: string}).img : null;
    // A roll entered by hand says what it is as a Foundry roll does ("Concentration save"). A number an offer added to a
    // test (named, no dice: Guided Strike) reads as the bonus it is ("+10").
    const enteredRolls = view.enteredRolls.map(entry => ({...entry, flavor: rollFlavor(entry.label, foundry.game?.i18n),
      ...(entry.details ? {detailsHtml: detailsHtml(entry.details, entry.total)} : {}),
      ...((entry.label?.name && !entry.formula) ? {total: (entry.total < 0) ? `${entry.total}` : `+${entry.total}`} : {})}));
    const content = await foundry.renderTemplate(RESOLUTION_CARD_TEMPLATE, {...view, enteredRolls, actionImg, rollHtml,
      ...((!view.targets.length && !view.untargeted && actsOnAreaOnly(action)) ? {emptyArea: CHAT_OUTCOME_KEYS.emptyArea} : {}),
      // A costly Material component, so its table can take it: nothing is charged.
      materials: (action as {system?: {definition?: {metadata?: {materials?: string}}}}).system?.definition?.metadata?.materials ?? null});
    const gmUserIds = [...(foundry.game?.users ?? [])].flatMap(user => (user.isGM && user.id ? [user.id] : []));
    // Setting a hidden area (a trap) is told to GMs only: a public card would give it away.
    const hidden = (action as {system?: {definition?: {area?: {persistence?: {hidden?: boolean}}}}}).system?.definition?.area?.persistence?.hidden;
    const visibility = chatVisibilityForMode(hidden ? "gm" : messageMode, {initiatorUserId, gmUserIds});
    // The Token it acted from speaks: given only the Actor, Foundry picks a linked one on this (the authority's) canvas.
    const tokenRef = result.source?.tokenRef;
    const token = tokenRef ? (globalThis as {fromUuidSync?(uuid: string): unknown}).fromUuidSync?.(tokenRef) ?? undefined : undefined;
    const message = await foundry.ChatMessage.create({
      ...(initiatorUserId ? {author: initiatorUserId} : {}),
      // A hidden one is not named to the table; a whispered card is read only by GMs and by who used it.
      speaker: (visibility.whisper.length ? null : hiddenSpeaker(token as {hidden?: boolean} | undefined,
        foundry.game?.i18n?.localize("WILDPATH.REACTIONS.Event.Someone") ?? "")) ?? foundry.ChatMessage.getSpeaker({actor, token}),
      content,
      rolls: rolls.map(roll => roll.toJSON()),
      whisper: [...visibility.whisper],
      blind: visibility.blind,
      // Each named target's Miss, Critical hit, Saved or Immune floats over its Tokens (floating-text.mts).
      flags: {wildpath: {resolutionId, floating: [...floatingOutcomes(view), ...immuneOutcomes(view, action, uuid => {
        // A card names its targets by Token; the Token's Actor holds the immunities.
        const document = (globalThis as {fromUuidSync?(uuid: string): unknown}).fromUuidSync?.(uuid) as {actor?: ImmuneActor} | null;
        return (document?.actor ?? document) as ImmuneActor | null;
      }, actor)]}}
    });
    return {ok: true, posted: true, message};
  };
}

/** Whether an Action only acts on the creatures in an area as it is used: what leaves one behind did something without any. */
function actsOnAreaOnly(action: unknown) {
  const {targeting, area, damage, healing, save, effects} = (action as {system?: {definition?: {targeting?: {type?: string}; area?: {persistence?: unknown};
    damage?: unknown; healing?: unknown; save?: unknown; effects?: unknown}}}).system?.definition ?? {};
  return (targeting?.type === "area") && !area?.persistence && [damage, healing, save, effects].flat().some(Boolean);
}

interface PooledActor {system?: {pools?: Iterable<{id: string; label?: string | null}>}; hiddenPoolNames?(forPlayers?: boolean): ReadonlyMap<string, string>}
type CardTarget = ReturnType<typeof createResolutionCardViewModel>["targets"][number];

/** A creature the card does not name keeps its pools to itself: a pool's name can tell what it is. */
const withoutPools = ({pools: _pools, ...target}: CardTarget): CardTarget => target;

/** Each pool by the name its creature's players read, an unidentified Item's by what that Item is called to them. */
function namedPools(pools: NonNullable<CardTarget["pools"]>, creature: PooledActor | null) {
  const hidden = creature?.hiddenPoolNames?.(true);
  const own = [...(creature?.system?.pools ?? [])];
  return pools.map(pool => ({...pool, name: hidden?.get(pool.resourceId) ?? own.find(({id}) => id === pool.resourceId)?.label ?? pool.resourceId}));
}

const FLOATED = new Set<string>([CHAT_OUTCOME_KEYS.miss, CHAT_OUTCOME_KEYS.critical, CHAT_OUTCOME_KEYS.saveSuccess,
  CHAT_OUTCOME_KEYS.checkSuccess, CHAT_OUTCOME_KEYS.legendaryResistance]);

/**
 * The outcomes that float over targets: a named target's Miss, Critical hit or Saved (hidden targets have no uuid). A save
 * an item turned (Ring of Evasion) floats as Saved: a floating label has no name to fill.
 */
export function floatingOutcomes(view: ReturnType<typeof createResolutionCardViewModel>) {
  return view.targets.flatMap(target => (target.uuid ? [target.attack, target.save] : [])
    .map(outcome => ((outcome?.label === CHAT_OUTCOME_KEYS.succeededInstead) ? {...outcome, label: CHAT_OUTCOME_KEYS.saveSuccess} : outcome))
    .flatMap(outcome => (outcome && FLOATED.has(outcome.label) ? [{uuid: target.uuid!, label: outcome.label}] : [])));
}

interface ImmuneActor {getConditionImmunities?(giver?: unknown, options?: {giving?: boolean}): readonly string[]}
interface ConditionEffect {type?: string; conditionId?: string; levels?: number; saveOutcomePolicy?: unknown;
  application?: {saveOutcomePolicy?: unknown}}

/**
 * "Immune" over each named target the Action gives a condition it is immune to (`ConditionImmunity`): a condition that
 * reaches it, so not after a miss, and a "only on a failed save" one not after a success.
 */
export function immuneOutcomes(view: ReturnType<typeof createResolutionCardViewModel>, action: unknown,
  resolve: (uuid: string) => ImmuneActor | null | undefined, giver: unknown = null) {
  const effects = (((action as {system?: {definition?: {effects?: ConditionEffect[]}}} | null)?.system?.definition?.effects) ?? [])
    .filter(effect => (effect.type === "condition") && effect.conditionId && ((effect.levels ?? 1) > 0));
  if ( !effects.length ) return [];
  return view.targets.flatMap(target => {
    if ( !target.uuid || (target.attack?.label === CHAT_OUTCOME_KEYS.miss) ) return [];
    // A check in the save's place (`save.check`) that succeeded too.
    const saved = ([CHAT_OUTCOME_KEYS.saveSuccess, CHAT_OUTCOME_KEYS.checkSuccess] as unknown[]).includes(target.save?.label);
    const reaching = effects.filter(effect => !(saved && ((effect.saveOutcomePolicy ?? effect.application?.saveOutcomePolicy) === "failure")));
    const immunities = resolve(target.uuid)?.getConditionImmunities?.(giver, {giving: true}) ?? [];
    return reaching.some(effect => immunities.includes(effect.conditionId!)) ? [{uuid: target.uuid, label: CHAT_OUTCOME_KEYS.immune}] : [];
  });
}

// Foundry globals are untyped here; this is the only place they are read.
function foundryGlobals({ChatMessage, Roll, renderTemplate, game}: {
  ChatMessage: ChatMessageClass | null;
  Roll: RollClass | null;
  renderTemplate: RenderTemplate | null;
  game: GameLike | null;
}) {
  const globals = globalThis as {
    ChatMessage?: ChatMessageClass;
    Roll?: RollClass;
    foundry?: {applications?: {handlebars?: {renderTemplate?: RenderTemplate}}};
    game?: GameLike;
  };
  const chat = ChatMessage ?? globals.ChatMessage;
  const roll = Roll ?? globals.Roll;
  const render = renderTemplate ?? globals.foundry?.applications?.handlebars?.renderTemplate;
  if ( !chat || !roll || !render ) throw new Error("Foundry ChatMessage, Roll and renderTemplate are required to post a chat card.");
  return {ChatMessage: chat, Roll: roll, renderTemplate: render, game: game ?? globals.game ?? null};
}
