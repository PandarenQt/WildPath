/**
 * Cast options (gap framework 4): what a feature or Item lets its creature do to a spell it casts, as data. An active
 * Item's `flags.wildpath.castOption` (docs/architecture/classes-and-spellcasting.md, "Cast options"):
 *
 *     {choice?: string | {id, label?, none?}, value?, order?, name?, label?, labelFrom?, anyAction?: true,
 *      cost?: {capability, amount}, when?: <predicate>, slot?: true, effects?: [<configuration effect>, ...]}
 *
 * Each spell Action its creature reads (any Action for an `anyAction` option) gets, per `choice` (default
 * "cast-option"), a choice of None and the options that apply: `when` holds on its cast facts (castFacts), its `cost`
 * pool holds the amount (a value expression over the cast facts: Psionic Sorcery's `castLevel`), and each effect can
 * change this Action. A `slot: true` option is no choice of its own: its spell's slot choice gets a branch cast at the
 * spell's own level, spending nothing (a Ritual: RITUAL_CAST, every creature's) or, with a `cost`, that pool, its
 * effects applied only when that branch is picked (`effectsByResourceId`). Metamagic is the first user
 * (LEGACY_METAMAGIC). Seeking Spell is a test offer instead. A die its creature's effects hold for spells
 * (`addDie.spell`) is a choice too (heldDiceChoices).
 * An `unprepared: true` option is no choice either: its creature casts the spells its `when` holds for though it has not
 * prepared them, by their free slot branch alone, so only while they have one (Ritual Adept: castsUnprepared).
 * An `always: true` option is no choice either: its effects are on every spell it applies to. `set-save` is for the save
 * to ask about (Sculpt Spells' `spared`, action-pipeline-resolver.mjs); `set-duration` with `concentration: false` casts
 * it without concentration, for its own length or the `duration` given.
 * What level a cast counts as is no option: `castingLevel` Modifiers (withCountedLevels).
 * Two more change the other options, not the spell: `{again: "<choice id>", label?}` asks that choice a second time, the
 * option picked in the first refused (Sorcery Incarnate), and `{free: "<tag>"}` offers each option whose chosen tags
 * include `<tag>` at no cost too, once per combat turn (Arcane Apotheosis: recordFreeOption).
 */

import {canActFrom} from "./acting-origin.mjs";
import {withDuration} from "./action-configuration.mjs";
import {combatTurnKey, fightOf, runningTurnOf} from "./combat.mjs";
import {durationSeconds} from "./combat-timeline.mjs";
import {damageTypeKey} from "./damage-type-label.mjs";
import {effectSpellDice, itemCounts} from "./effect-sources.mjs";
import {evaluatePredicate} from "./predicates.mjs";
import {actionFacts} from "./rule-elements.mjs";
import {isFollowUp, isUnprepared, RITUAL_CAST, spellBaseLevel} from "./spellcasting.mjs";
import {evaluateValueExpression} from "./value-expressions.mjs";

type Data = Record<string, any>;
type Option = {id: string; value: string; label: string; labelData: Data; effects: Data[]; metadata?: Data};

/** A use carrying this tag bars its creature's spells of level 1+ for the rest of the combat turn (recordQuickened). */
export const NO_LEVELED_SPELL_AFTER = "no-leveled-spell-after";
/** The tag, with a `free` option's own tag after it, of a use that took a cast option at no cost (recordFreeOption). */
export const FREE_OPTION = "free-option:";
const SIX_TYPES = Object.freeze(["acid", "cold", "fire", "lightning", "poison", "thunder"]);
const PRESENCE_COUNT = Object.freeze({type: "max", terms: [{type: "constant", value: 1}, {type: "ability-modifier", ability: "presence"}]});
const METAMAGIC = Object.freeze({id: "metamagic", label: "WILDPATH.METAMAGIC.Choice", none: "WILDPATH.METAMAGIC.None"});
// Each carries `metamagic` and `metamagic:<option>` once chosen (add-tags), which action.completed Triggers match.
const used = (value: string, more: string[] = []) => ({type: "add-tags", tags: ["metamagic", `metamagic:${value}`, ...more]});
const metamagic = (value: string, order: number, amount: number, effects: Data[], more: Data = {}, tags: string[] = []) => ({
  choice: METAMAGIC, value, order, name: `WILDPATH.METAMAGIC.Name.${value}`, label: "WILDPATH.METAMAGIC.Cost", cost: {capability: "font-of-magic", amount},
  effects: [...effects, used(value, tags)], ...more});

/**
 * The 2024 Metamagic options as cast options: what an Item's old `flags.wildpath.metamagic` id (written before
 * castOption) stands for, and what the converter writes onto each option's feature.
 * - Quickened: not after a level 1+ spell this turn; its tag NO_LEVELED_SPELL_AFTER bars one after it (the runtime's
 *   `flags.wildpath.quickenedTurn`).
 * - Distant: shortcut: no Distant Spell on a teleport, whose range is the reach to a creature it brings along; upgrade
 *   when the landing picker reads the configured `teleport.distance`.
 * - Heightened and Careful are asked when the save is rolled (action-pipeline-resolver.mjs); Empowered is a choice of its
 *   own (2024: "even if you've already used a different Metamagic option").
 */
export const LEGACY_METAMAGIC: Readonly<Record<string, Data>> = Object.freeze({
  quickened: metamagic("quickened", 1, 2, [{type: "replace-cost", from: "action", to: "bonus-action"}],
    {when: {not: {equals: {path: "slotSpellThisTurn", value: true}}}}, [NO_LEVELED_SPELL_AFTER]),
  twinned: metamagic("twinned", 2, 1, [{type: "scale-targets", level: 1, baseLevel: 0}]),
  transmuted: metamagic("transmuted", 3, 1, [{type: "replace-damage-type", damageTypes: [...SIX_TYPES]}],
    {label: "WILDPATH.METAMAGIC.Transmuted", labelFrom: "WILDPATH.METAMAGIC.TransmutedFrom"}),
  distant: metamagic("distant", 4, 1, [{type: "scale-range", factor: 2, touch: {value: 30, unit: "ft"}}], {when: {notTagsAny: ["teleport"]}}),
  extended: metamagic("extended", 5, 1, [{type: "scale-duration", factor: 2, maxSeconds: 86400, concentrationAdvantage: true}],
    {when: {atLeast: {path: "lastsSeconds", value: 60}}}),
  heightened: metamagic("heightened", 6, 2, [{type: "set-save", key: "heightened", value: true}]),
  careful: metamagic("careful", 7, 1, [{type: "set-save", key: "careful", value: PRESENCE_COUNT}]),
  subtle: metamagic("subtle", 8, 1, [{type: "remove-components"}]),
  empowered: {choice: {id: "empowered", label: "WILDPATH.METAMAGIC.empowered", none: "WILDPATH.PROMPT.No"}, value: "empowered", order: 9,
    label: "WILDPATH.METAMAGIC.Empowered", cost: {capability: "font-of-magic", amount: 1},
    effects: [{type: "empower-damage", count: PRESENCE_COUNT}, used("empowered")]}
});

/**
 * An Item's cast option while its rules count (itemCounts), and the gear that granted it is equipped and attuned when it
 * needs it (an Amulet of the Devout's feature): its castOption, else the one its old `metamagic` id names.
 */
export function castOptionOf(item: Data | null | undefined, actor?: Data | null): Data | null {
  const flags = item?.flags?.wildpath;
  const option = flags?.castOption ?? LEGACY_METAMAGIC[String(flags?.metamagic ?? "")] ?? null;
  const gear = flags?.grantedBy ? [...(actor?.items ?? [])].find((entry: Data) => entry?.id === flags.grantedBy) : null;
  if ( gear && ((gear.system?.active === false) || (gear.system?.attunement === "required")) ) return null;
  return (option && (itemCounts as (item: Data, actor?: Data | null) => boolean)(item as Data, actor)) ? option : null;
}

/**
 * What a cast option's `when` sees: actionFacts' `tags` and `castLevel` (its bound level, else its own: options are
 * offered before its slot is picked); `rangeType`, its range's own (`touch`, `ranged`, `self`); `lastsSeconds`, its longest effect or concentration; `inCombat`;
 * `slotSpellThisTurn`, a spell slot spent by its creature this combat turn; `ownTurn`, as requiresContext's; `conditions`,
 * its statuses (`hasCondition`: an effect's own too); and `grantedBy` (grantFacts).
 * withCastOptions adds its creature (`actor`).
 */
export function castFacts(raw: Data, actor: Data | null | undefined, item?: Data | null): Data {
  const turn = combatTurnKey(actor);
  const fight = fightOf(actor);
  const lasting = [...(raw.effects ?? []).map((effect: Data) => effect?.duration), raw.concentration?.duration].map(durationSeconds);
  return {...(actionFacts as (definition: Data) => Data)(raw),
    rangeType: raw.range?.type ?? null, lastsSeconds: Math.max(0, ...lasting), inCombat: turn !== null, slotSpellThisTurn: (turn !== null) && (actor?.flags?.wildpath?.slotSpellTurn === turn),
    ownTurn: !fight || runningTurnOf(actor, fight), conditions: [...(actor?.statuses ?? [])], grantedBy: grantFacts(item, actor)};
}

/**
 * How an Action's Item came to its creature, for a predicate (`grantedBy.*`, cast options and action-definitions.mjs'
 * actionFacts alike): `type`, the type of the Item its `flags.wildpath.grantedBy` names (`gear` for a magic item's), and
 * `step`, the title of the `grant` advancement step of one of its creature's Items that lists it (by its compendium
 * source: a subclass's "Psionic Spells", which the level-up stamps with its class's id), each null without one.
 */
export function grantFacts(item: Data | null | undefined, actor: Data | null | undefined): Data {
  const items = [...(actor?.items ?? [])];
  const grantedBy = item?.flags?.wildpath?.grantedBy;
  const granter = grantedBy ? items.find((entry: Data) => entry?.id === grantedBy) : null;
  const source = item?._stats?.compendiumSource;
  const step = source ? items.flatMap((entry: Data) => entry?.system?.advancement ?? [])
    .find((entry: Data) => (entry?.type === "grant") && (entry.items ?? []).includes(source)) : null;
  return {type: granter?.type ?? null, step: step?.title ?? null};
}

/** A cast option's cost amount on these cast facts (a value expression: Psionic Sorcery's `castLevel`), null when unknown. */
function costAmount(option: Data, facts: Data): number | null {
  const amount = option.cost?.amount ?? 1;
  if ( typeof amount !== "object" ) return Number(amount);
  const worked = (evaluateValueExpression as (expression: unknown, context: Data) => {ok: boolean; value?: number})(amount, facts);
  return (worked.ok && (Number(worked.value) > 0)) ? Math.trunc(Number(worked.value)) : null;
}

/**
 * An Action's definition with the cast options its creature's Items give, and every creature's Ritual cast: a spell's,
 * or any Action's for an option marked `anyAction` (Amulet of the Devout paying a Channel Divinity). `item` is its own
 * Item, for `grantedBy`.
 */
export function withCastOptions(raw: Data | null, actor: Data | null | undefined, item?: Data | null): Data | null {
  return withCountedLevels(withOfferedOptions(raw, actor, item), actor, item);
}

const COUNTED_LEVELS = Object.freeze(["castingLevel", "castingLevel.slot", "castingLevel.ceiling"]);

/**
 * A spell's levels as its creature's Modifiers make them count: `castingLevel` adds to any cast of it, `castingLevel.slot` to
 * one paid with a spell slot, and the lowest `castingLevel.ceiling` holds it down; never below the spell's own level nor
 * above 9. The slot spent stays as it is: its choice's `metadata.countsAs` (`{slot, other}`, each by level, only those that
 * change) is read as its payment is worked out (inferResourceOptionMetadata). A cantrip, a follow-up of a spell already cast
 * and an item's cast at a level of its own (`fromCast`) keep theirs.
 */
function withCountedLevels(definition: Data | null, actor: Data | null | undefined, item?: Data | null): Data | null {
  if ( !definition?.tags?.includes("spell") || isFollowUp(definition) || !actor?.hasModifiers?.(COUNTED_LEVELS, item)
    || (definition.configuration ?? []).some((choice: Data | null) => choice?.fromCast) ) return definition;
  const own = spellBaseLevel(definition);
  if ( !own ) return definition;
  const facts = castFacts(definition, actor, item);
  const counted = (level: number, slot: boolean): number => {
    // Not a Modifier on `all`, which is for rolls.
    const read = (domains: string[]): number[] => (actor.getStatistic(domains, {item, tags: facts.tags, auras: true, context: {...facts, castLevel: level}}).applied ?? [])
      .filter((modifier: Data) => domains.some(domain => [...(modifier.domains ?? [])].includes(domain))).map((modifier: Data) => Number(modifier.value)).filter(Number.isFinite);
    const added = read(["castingLevel", ...(slot ? ["castingLevel.slot"] : [])]).reduce((total, value) => total + value, 0);
    return Math.max(own, Math.min(9, level + Math.trunc(added), ...read(["castingLevel.ceiling"])));
  };
  const changed = (slot: boolean) => Object.fromEntries(Array.from({length: 10 - own}, (_, index) => own + index)
    .map(level => [level, counted(level, slot)]).filter(([level, as]) => level !== as));
  const countsAs = {slot: changed(true), other: changed(false)};
  if ( !Object.keys({...countsAs.slot, ...countsAs.other}).length ) return definition;
  return {...definition, configuration: definition.configuration.map((choice: Data) => ((choice?.id !== "spell-slot") ? choice
    : {...choice, metadata: {...(choice.metadata ?? {}), countsAs}}))};
}

/** withCastOptions, before what its levels count as. */
function withOfferedOptions(raw: Data | null, actor: Data | null | undefined, item?: Data | null): Data | null {
  const spell = Boolean(raw?.tags?.includes("spell"));
  // Most Actions are no spell and no Item gives an option for them: the flag alone says so, before itemCounts is asked.
  if ( !raw || (!spell && ![...(actor?.items ?? [])].some(entry => entry?.flags?.wildpath?.castOption?.anyAction)) ) return raw;
  const pools = new Map<string, number>((actor?.system?.pools ?? []).map((pool: Data) => [pool.id, Number(pool.value) || 0]));
  const facts = castFacts(raw, actor, item);
  const turn = combatTurnKey(actor);
  const active = ({option}: {option: Data}) => evaluatePredicate(option.when ?? null, {...facts, actor}).ok;
  // Each with its Item's id, the value of one that names none. shortcut: a slot option with effects and no cost is not
  // offered, as its free branch could carry no effects of its own; upgrade when a free slot branch can.
  const known = [...(spell ? [{option: RITUAL_CAST as Data, id: "ritual"}] : []), ...[...(actor?.items ?? [])]
    .map(item => ({option: castOptionOf(item, actor) as Data, id: String(item?.id ?? item?._id ?? "cast-option")})).filter(entry => entry.option)]
    .filter(({option}) => spell || (option.anyAction && !option.slot))
    .filter(({option}) => !option.slot || option.cost || !option.effects?.length)
    // Its creature too, so `hasFeature` can name an Item it holds (a focus option's tool).
    .filter(active);
  const affordable = (option: Data) => !option.cost || ((costAmount(option, facts) ?? Infinity) <= (pools.get(option.cost.capability) ?? 0));
  // What each costly option's tags let it cost nothing by, while not used this turn.
  const freed = known.map(({option}) => (option.free ? `${FREE_OPTION}${option.free}` : ""))
    .filter(tag => tag && ((turn === null) || (actor?.flags?.wildpath?.onceUsed?.[tag] !== turn)));
  const freeBy = (option: Data) => ((option.cost && !option.slot) ? freed.find(tag => (option.effects ?? []).some((effect: Data) =>
    (effect?.type === "add-tags") && (effect.tags ?? []).includes(tag.slice(FREE_OPTION.length)))) : undefined);
  const again = known.filter(({option}) => option.again).map(({option}) => option);
  const offered = known.filter(({option}) => !option.again && !option.free && (affordable(option) || freeBy(option)))
    .sort((a, b) => (Number(a.option.order) || 0) - (Number(b.option.order) || 0));
  // Named by its option's `label` (a Ritual), but not when a plain free cast is offered too, as that one is the better.
  const free = offered.filter(({option}) => option.slot && !option.cost).map(({option}) => option);
  let definition = free.length ? withFreeSlot(raw, spellBaseLevel(raw), free.every(option => option.label) ? free[0]! : null) : raw;
  for ( const {option} of offered.filter(entry => entry.option.slot && entry.option.cost) ) {
    definition = withPaidSlot(definition, option, costAmount(option, facts)!, facts.castLevel ?? spellBaseLevel(raw), actor, pools);
  }
  // As written: an amount by the level its slot is yet to choose is worked out at the save. A save its lasting area asks for
  // later too (Delayed Blast Fireball's explosion), its level written in as the area is placed.
  for ( const {option} of offered.filter(entry => entry.option.always) ) for ( const effect of option.effects ?? [] ) {
    if ( (effect.type === "set-duration") && resolvedEffect(effect, raw, actor, pools) ) {
      definition = (withDuration as (definition: Data, duration: Data | null, options: Data) => Data)({...definition}, effect.duration ?? null, {concentration: false});
    }
    if ( effect.type !== "set-save" ) continue;
    const saving = (action: Data): Data => (action?.save ? {...action, save: {...action.save, [effect.key]: effect.value}} : action);
    definition = saving(definition);
    const triggers = definition.area?.persistence?.triggers;
    if ( triggers?.length ) definition = {...definition, area: {...definition.area, persistence: {...definition.area.persistence,
      triggers: triggers.map((trigger: Data) => (trigger.action?.save ? {...trigger, action: saving(trigger.action)} : trigger))}}};
  }
  const groups = new Map<string, {choice: Data; options: Option[]}>();
  const seen = new Set<string>();
  for ( const {option, id} of offered.filter(entry => !entry.option.slot && !entry.option.always && !entry.option.unprepared) ) {
    // An option two Items give (the same value, else the same data) is offered once.
    const key = String(option.value ?? JSON.stringify(option));
    if ( seen.has(key) ) continue;
    seen.add(key);
    const choice = (typeof option.choice === "string") ? {id: option.choice} : (option.choice ?? {id: "cast-option"});
    if ( (definition.configuration ?? []).some((entry: Data) => entry?.id === choice.id) ) continue;
    const value = String(option.value ?? id);
    const free = freeBy(option);
    // `once`: two choices may not pick options sharing one (validateChoiceConflicts), the same option or the turn's free one.
    const options = [...(affordable(option) ? castOptionChoices(option, raw, actor, value, option.cost ? costAmount(option, facts) : null, pools)
      .map(entry => ({...entry, metadata: {once: [value]}})) : []),
    ...(free ? castOptionChoices({...option, cost: null, freeOf: true, effects: [...(option.effects ?? []), {type: "add-tags", tags: [free]}]},
      raw, actor, `${value}:free`, null, pools).map(entry => ({...entry, metadata: {once: [value, free]}})) : [])];
    if ( !options.length ) continue;
    const group = groups.get(choice.id) ?? {choice, options: [] as Option[]};
    group.options.push(...options);
    groups.set(choice.id, group);
  }
  const held = heldDiceChoices(raw, actor);
  if ( !groups.size && !held.length ) return definition;
  const asked = [...groups.values()].flatMap(({choice, options}) => {
    // Once more only with another option to pick.
    const second = (new Set(options.map(option => option.metadata!.once[0])).size > 1) ? again.find(option => option.again === choice.id) : null;
    return [choice, ...(second ? [{...choice, id: `${choice.id}:again`, label: second.label ?? "WILDPATH.CASTOPTION.Again"}] : [])].map(entry => ({id: entry.id,
      type: "select-one", label: entry.label ?? "WILDPATH.CASTOPTION.Choice", required: true, defaultValue: "none",
      options: [{id: "none", label: entry.none ?? "WILDPATH.CASTOPTION.None", value: "none"}, ...options]}));
  });
  return {...definition, configuration: [...(definition.configuration ?? []), ...asked, ...held]};
}

/**
 * A choice for each die its creature's effects let it add to a spell's damage or healing (`addDie.spell`, effectSpellDice:
 * Magical Inspiration's Bardic Inspiration die): chosen, the die is one more part of the spell's damage (its first part's
 * type as configured: add-damage, then its picked creature's own first part's: oneTargetParts), else of its targets' healing (not Temporary Hit Points), for one creature it reaches (`metadata.oneTarget`: its
 * user picks among several, the damage and healing stages), and its tag `spent-effect:<effect id>` ends the effect once the
 * spell completes (endEffectsOnActing). None on a spell that neither deals damage nor heals, nor on a follow-up of one
 * already cast (no cast).
 */
function heldDiceChoices(raw: Data, actor: Data | null | undefined): Data[] {
  if ( isFollowUp(raw) ) return [];
  const damage = (raw.damage ?? [])[0];
  const heals = (raw.healing ?? []).some((entry: Data) => !entry?.appliesTo && (entry?.healingType !== "temporary"));
  if ( !damage && !heals ) return [];
  return [...(actor?.effects ?? [])].flatMap((effect: Data) => {
    const dice = (effectSpellDice as (effect: Data, caster: Data | null | undefined) => {number: number; faces: number} | null)(effect, actor);
    if ( !dice ) return [];
    const id = `held-die:${effect.id}`;
    const part = {id, expression: {type: "dice", ...dice}, metadata: {oneTarget: true, sourceName: effect.name ?? ""}};
    const added = damage ? {type: "add-damage", damage: [{...part, provenance: "additional"}]}
      : {type: "add-healing", healing: [part]};
    return [{id, type: "select-one", label: "WILDPATH.CASTOPTION.HeldDie", required: true, defaultValue: "none",
      options: [{id: "none", label: "WILDPATH.CASTOPTION.None", value: "none"}, {id: "add", value: "add",
        label: (dice.number > 1) ? "WILDPATH.INSPIRATION.AddDice" : "WILDPATH.INSPIRATION.AddDie", labelData: {name: effect.name ?? "", ...dice},
        effects: [added, {type: "add-tags", tags: [`spent-effect:${effect.id}`]}]}]}];
  });
}

/**
 * Its slot choice with a branch that spends nothing, once, cast at the spell's own level (freeSlotBranch), and named as
 * `named` (an option's `name` and `label`; `metadata.freeCastAs`) when this adds it.
 */
function withFreeSlot(raw: Data, level: number | null, named: Data | null): Data {
  const slot = (raw.configuration ?? []).find((entry: Data) => entry?.id === "spell-slot");
  if ( !slot || !level ) return raw;
  const opened = freeSlotBranch(slot, level);
  const shown = (named && (opened !== slot))
    ? {...opened, metadata: {...opened.metadata, freeCastAs: {name: named.name ?? named.label, label: named.label}}} : opened;
  return {...raw, configuration: raw.configuration.map((entry: Data) => ((entry !== slot) ? entry : shown))};
}

/**
 * Its slot choice with a branch paying a slot option's `cost` (`amount`, worked out) from its pool instead, cast at `level`
 * (`levelByResourceId`, as withSpellChoices' pools), its effects applied only when that branch is picked
 * (`effectsByResourceId`); unchanged when one of them can't change this spell or the pool already pays a branch.
 */
function withPaidSlot(raw: Data, option: Data, amount: number, level: number | null, actor: Data | null | undefined,
  pools: Map<string, number>): Data {
  const slot = (raw.configuration ?? []).find((entry: Data) => entry?.id === "spell-slot");
  const capability = String(option.cost.capability);
  const effects = resolvedEffects(option, raw, actor, pools);
  if ( !slot || !level || !effects || (slot.levelByResourceId?.[capability] != null) ) return raw;
  const paid = {...slot, cost: {anyOf: [...(slot.cost?.anyOf ?? []), [{capability, amount}]]},
    levelByResourceId: {...(slot.levelByResourceId ?? {}), [capability]: level},
    ...(effects.length ? {effectsByResourceId: {...(slot.effectsByResourceId ?? {}), [capability]: effects}} : {})};
  return {...raw, configuration: raw.configuration.map((entry: Data) => ((entry !== slot) ? entry : paid))};
}

/** A cast option's effects worked out for this Action (resolvedEffect), null when one of them can't change it. */
function resolvedEffects(option: Data, raw: Data, actor: Data | null | undefined, pools: Map<string, number>): Data[] | null {
  const effects: Data[] = [];
  for ( const effect of option.effects ?? [] ) {
    const resolved = resolvedEffect(effect, raw, actor, pools);
    if ( !resolved ) return null;
    effects.push(resolved);
  }
  return effects;
}

/**
 * A slot choice with a branch that spends nothing, cast at `level` (`metadata.freeCastLevel`), unless it has one: a
 * Ritual's, a Spell Mastery spell's (action-definitions.mjs withSpellChoices).
 */
export function freeSlotBranch(slot: Data, level: number): Data {
  if ( (slot.cost?.anyOf ?? []).some((branch: Data[]) => !branch.length) ) return slot;
  return {...slot, cost: {anyOf: [...(slot.cost?.anyOf ?? []), []]}, metadata: {...(slot.metadata ?? {}), freeCastLevel: level}};
}

const freeBranch = (branch: Data[]) => !branch.length;

/**
 * Whether its creature may cast this unprepared spell now: an `unprepared` cast option holds for it and its slot choice
 * has a branch that spends nothing (a Ritual's). False for a prepared one.
 * shortcut: "in your spellbook" is any spell it holds, another class's too; upgrade when a spell keeps its class.
 */
export function castsUnprepared(item: Data | null | undefined): boolean {
  if ( (item?.system?.prepared !== false) || !isUnprepared(item) ) return false;
  const actor = item.actor ?? null;
  const raw = item.system.definition;
  const facts = {...castFacts(raw, actor, item), actor};
  return [...(actor?.items ?? [])].some((entry: Data) => {
    const option = castOptionOf(entry, actor);
    return (option?.unprepared === true) && evaluatePredicate(option.when ?? null, facts).ok;
  }) && Boolean(withCastOptions(raw, actor, item)?.configuration
    .some((entry: Data) => (entry?.id === "spell-slot") && (entry.cost?.anyOf ?? []).some(freeBranch)));
}

/** A spell its creature can't cast as it has not prepared it: what the bar leaves out, and Item#use and the authority refuse. */
export const barredUnprepared = (item: Data | null | undefined) => isUnprepared(item) && !castsUnprepared(item);

/** Why an Action switched off can't be used (a lang key), null when it is on: another replaced it, or it was put down. */
export const switchedOffReason = (item: Data | null | undefined) => ((item?.system?.active !== false) ? null
  : item.flags?.wildpath?.replaced ? "WILDPATH.LEVELUP.Replaced" : "WILDPATH.REFUSAL.Equip");

/** An unprepared spell cast through an `unprepared` option: its slot choice keeps only the branch that spends nothing. */
export function withUnpreparedCast(raw: Data, item: Data | null | undefined): Data {
  if ( !castsUnprepared(item) ) return raw;
  return {...raw, configuration: raw.configuration.map((entry: Data) => ((entry?.id === "spell-slot")
    ? {...entry, cost: {anyOf: entry.cost.anyOf.filter(freeBranch)}} : entry))};
}

/**
 * One cast option's choices for this spell, its effects worked out against the spell and its caster; none when one of
 * its effects can't change this spell. A `replace-damage-type` with `damageTypes` and no `damageType` is one choice
 * per listed type the spell deals and other listed type (Transmuted Spell).
 */
function castOptionChoices(option: Data, raw: Data, actor: Data | null | undefined, value: string, cost: number | null,
  pools: Map<string, number>): Option[] {
  const effects = resolvedEffects(option, raw, actor, pools);
  if ( !effects ) return [];
  const count = effects.find(effect => Number.isFinite(effect.count))?.count;
  // A lang key with its data; `<key>One` when its count (else its cost) is 1, a default key by its cost only
  // (WILDPATH.CASTOPTION.CostOne), and `<key>Free` for one offered at no cost (`freeOf`: WILDPATH.CASTOPTION.CostFree). A data
  // value that is a key is localized too.
  const one = option.freeOf ? "Free" : ((option.label ? (count ?? cost) : cost) === 1) ? "One" : "";
  const labelled = (key: string, data: Data = {}) => ({label: `${key}${one}`,
    labelData: {name: option.name ?? "", ...((cost === null) ? {} : {cost}), ...((count === undefined) ? {} : {count}), ...data}});
  const paid = (list: Data[]) => [...(option.cost ? [{type: "add-cost", cost: {allOf: [{capability: option.cost.capability, amount: cost}]}}] : []), ...list];
  const listed = effects.findIndex(effect => (effect.type === "replace-damage-type") && Array.isArray(effect.damageTypes) && !effect.damageType);
  if ( listed < 0 ) return [{id: value, value, ...labelled(option.label ?? (((cost === null) && !option.freeOf) ? "WILDPATH.CASTOPTION.Free" : "WILDPATH.CASTOPTION.Cost")),
    effects: paid(effects)}];
  const types: string[] = effects[listed]!.damageTypes;
  const components = (raw.damage ?? []).filter((component: Data) => types.includes(component?.damageType));
  const from = [...new Set<string>(components.map((component: Data) => component.damageType))];
  const swap = (source: string, type: string): Data[] => effects.map((effect, index) => ((index !== listed) ? effect : {type: "replace-damage-type",
    damageType: type, componentIds: components.filter((component: Data) => component.damageType === source).map((component: Data) => component.id)}));
  // One type dealt: one choice per other type; several (Prismatic Spray's rays): one per type dealt and other type.
  return from.flatMap(source => types.filter(type => type !== source).map(type => {
    const id = (from.length === 1) ? `${value}-${type}` : `${value}-${source}-${type}`;
    const words = (from.length === 1) ? labelled(option.label ?? "WILDPATH.CASTOPTION.Cost", {type: damageTypeKey(type)})
      : labelled(option.labelFrom ?? option.label ?? "WILDPATH.CASTOPTION.Cost", {from: damageTypeKey(source), type: damageTypeKey(type)});
    return {id, value: id, ...words, effects: paid(swap(source, type))};
  }));
}

/** A cast option's effect for this spell, null when it can't change it. A value expression `count` or `value` is worked out. */
function resolvedEffect(effect: Data, raw: Data, actor: Data | null | undefined, pools: Map<string, number>): Data | null {
  // One that can't be worked out (a creature with no Presence score) is left out, so the effect's own default applies.
  const resolved: Data = {...effect};
  for ( const key of ["count", "value"] ) {
    const expression = effect[key];
    if ( !expression || (typeof expression !== "object") || !("type" in expression) ) continue;
    const worked = (evaluateValueExpression as (expression: unknown, context: Data) => {ok: boolean; value?: number})(expression,
      {actor, actorSystem: actor?.system});
    if ( worked.ok ) resolved[key] = Math.trunc(Number(worked.value) || 0);
    else delete resolved[key];
  }
  switch ( effect.type ) {
    case "replace-cost": {
      // Paid from one of its creature's pools instead (Amulet of the Devout's charge for a Channel Divinity): while it holds
      // what it replaces; of several (`from` a list: either class's Channel Divinity), the one this Action costs.
      const from = [effect.from].flat().find(id => (raw.costs?.allOf ?? []).some((cost: Data) => cost?.capability === id));
      const replaced = (raw.costs?.allOf ?? []).filter((cost: Data) => from && (cost?.capability === from));
      const needed = replaced.reduce((total: number, cost: Data) => total + (Number(cost.amount ?? 1) || 0), 0);
      return (replaced.length && (!pools.has(effect.to) || (pools.get(effect.to)! >= needed))) ? {...resolved, from} : null;
    }
    case "scale-targets": {
      // Without its own `perLevel`, as many more as its spell's slot adds (Twinned Spell).
      if ( Number(effect.perLevel) > 0 ) return resolved;
      const own = (raw.configuration ?? []).flatMap((choice: Data) => choice?.effects ?? [])
        .find((entry: Data) => ["scaleTargets", "scale-targets"].includes(entry?.type));
      // A self spell's added creatures keep what its own scaling says of them (Etherealness: willing, within 10 feet).
      return own ? {...resolved, perLevel: Number(own.perLevel) || 1,
        ...(own.range ? {range: own.range} : {}), ...(own.notHostile ? {notHostile: true} : {})} : null;
    }
    case "scale-range": {
      // A range `factor` times as long; a touch spell's becomes `touch` (Distant Spell). It is a `set-range` once offered.
      const range = raw.range;
      if ( (range?.type === "touch") && effect.touch ) return {type: "set-range", range: {type: "ranged", normal: {...effect.touch}}};
      if ( (range?.type !== "ranged") || !(Number(range.normal?.value) > 0) ) return null;
      const longer = (distance: Data | undefined) => (distance ? {...distance, value: Number(distance.value) * (Number(effect.factor) || 1)} : distance);
      return {type: "set-range", range: {...range, normal: longer(range.normal), ...(range.long ? {long: longer(range.long)} : {})}};
    }
    case "act-from":
      // Only from a creature standing there now (Actor#hasActingOrigin).
      return (canActFrom(raw) && (actor?.hasActingOrigin?.(effect.actsFrom) ?? true)) ? resolved : null;
    case "set-save":
      // Not a target's check (`save.check`): it is no save.
      return (raw.save && !raw.save.check) ? resolved : null;
    case "empower-damage":
      // Dice anywhere in its damage: a cantrip's table of dice too.
      return (raw.damage ?? []).some((component: Data) => JSON.stringify(component?.expression ?? {}).includes('"type":"dice"')
        || /d\d/.test(String(component?.formula ?? ""))) ? resolved : null;
    case "set-duration":
      return ((raw.effects ?? []).some((entry: Data) => entry?.concentration) || raw.summon?.concentration || raw.transform?.concentration
        || raw.area?.persistence?.concentration || raw.concentration) ? resolved : null;
    default:
      return resolved;
  }
}
