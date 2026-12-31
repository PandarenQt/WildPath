import {createActionBarViewModel} from "./ui-view-models.mjs";
import {pickLabel, weaponForms} from "./combat-statistics.mjs";
import {asksBeforeRolls, holdsReactionPolicy, reactionPolicyOf} from "./automation-events.mjs";
import {attunementLets} from "./effect-sources.mjs";
import {activeEffectViews} from "./effect-views.mjs";
import {choiceCapabilities, discoverActionConfigurationChoices, withoutComponents, withReplacedCosts} from "./action-configuration.mjs";
import {actionDefinitionFromAction, actionDefinitionActivationCost} from "./action-definitions.mjs";
import {ACTOR_RESOURCE_TO_ECONOMY_ID, economyResourcesFromActorResources, resolvePaymentOptions} from "./action-economy.mjs";
import {deathSavesView, savesForDeath} from "./death-saves.mjs";
import {barredUnprepared, switchedOffReason} from "./cast-options.mjs";
import {weaponLostToForm} from "./transformations.mjs";
import {spellLevelOf} from "./spell-scrolls.mjs";
import {evaluatePredicate} from "./predicates.mjs";
import {requiresContext, requiresReason, slotTurnOf, tooFarGone, tooLongForCombat, waitsForTurn} from "./combat.mjs";
import {isWeaponActionPool} from "./weapon-actions.mjs";
import {movementCounter} from "./movement-modes.mjs";
import {WILDPATH} from "../config.mjs";

/**
 * What the in-play action bar shows for one creature (M6): its action-economy counters and pools, its Actions
 * grouped by what they cost (each ready or not, with why), and its active conditions. Availability is the
 * same payment discovery the authority uses, so the bar never decides a rule itself.
 */

type Data = Record<string, unknown>;
interface ResourceView {id: string; category: string; label: string; current: number; maximum: number; depleted: boolean;
  capped: boolean; source?: {slug?: string} | null}
/** Why a resource can't pay: how much was asked of it, and whose it is. */
interface Failure {resourceId?: string | null; code?: string | null; amount?: number | null; payer?: BarActor}
/** Why something can't be used: a lang key and its data. */
export interface Reason {key: string; name: string; by?: string; need?: number; left?: number}
interface ActionView {id: string | null; ref: string; label: string; img: string | null; enabled: boolean; group: string;
  disabledCode: string | null; cost?: {branches: Array<Array<{capability: string}>>}; payment?: {failures?: Failure[]; unpaidChoice?: string | null; unpaidReason?: string | null;
    defaultOptionId?: string | null; options?: Array<{id: string; resources?: Array<{resourceId?: string}>}>}}
/** An Action's button; `weaponActions`: its weapon's extra attacks, small buttons beside it. */
interface BarEntry {id: string | null; label: string; img: string; enabled: boolean; disabledCode: string | null; reason?: Reason; odds: ReturnType<typeof oddsView>;
  spends: string; costs: string; takes: unknown; lacks: string; slots?: ReturnType<typeof slotChoices>["slots"]; policy?: Data; weaponActions?: BarEntry[]}
interface GroupView {id: string; label: string; actions: string[]}
interface BarView {actorName: string | null; resources: ResourceView[]; actions: ActionView[]; groups: GroupView[]}
interface ConditionDefinition {id: string; name: string; img: string; stacking?: boolean}
/** The odds of an Action against one target (`foundryActionOdds`). */
export interface OddsEntry {name: string; kind: "attack" | "save" | "check"; chance: number; modifier: number; rollMode: string;
  defense?: number; dc?: number; ability?: string | null; automatic?: boolean;
  reasons?: ReadonlyArray<{mode: string; name: string}>}
interface BarActor {
  name?: string; img?: string; statuses?: Iterable<string>; items?: Iterable<{id?: string | null; type?: string; name?: string; flags?: Data; system?: {active?: boolean; attunement?: string}}>;
  effects?: Iterable<{system?: {type?: string; level?: number}; disabled?: boolean}>;
  system?: Data;
  flags?: Data;
  /** The rule barring an Action (Forbid: Silenced, a Quickened spell this turn), as the authority checks it. */
  forbiddingRule?(definition: unknown): {reason?: string; name?: string | null} | null;
  /** What holds a resource (`action`, `bonus`, a pool's id) to its ceiling, each a name or a lang key. */
  resourceCapNames?(id: string): string[];
}

/** The Actor's own name of each built-in economy resource (`economy.bonus-action`: `bonus`), as its caps name it. */
const CAP_IDS: Record<string, string | undefined> = Object.fromEntries(Object.entries(ACTOR_RESOURCE_TO_ECONOMY_ID as Record<string, string>).map(([own, id]) => [id, own]));

const viewModel = createActionBarViewModel as unknown as (options: {actor: BarActor; actions?: readonly unknown[]}) => BarView;
const policyOf = reactionPolicyOf as (item: unknown) => string;
/** How each reaction setting shows on its toggle. */
const POLICY_VIEWS = {
  matters: {icon: "fa-scale-unbalanced", label: "WILDPATH.ACTIONBAR.Policy.Matters"},
  ask: {icon: "fa-circle-question", label: "WILDPATH.ACTIONBAR.Policy.Ask"},
  always: {icon: "fa-bolt", label: "WILDPATH.ACTIONBAR.Policy.Always"},
  never: {icon: "fa-ban", label: "WILDPATH.ACTIONBAR.Policy.Never"}
};
/** One setting of a feature that adds a mode before a d20 (ROLL_ASK_POLICIES), as its button and its window show it. */
export const rollAskView = (id: string) => ({id, icon: ROLL_ASK_ICONS[id] ?? "", label: `WILDPATH.ROLLASK.${id}.Set`});
const ROLL_ASK_ICONS: Readonly<Record<string, string>> = {matters: "fa-scale-unbalanced", disadvantage: "fa-angles-down", saves: "fa-shield-halved",
  ask: "fa-circle-question", always: "fa-bolt", never: "fa-ban"};
/** A level's slots (spellSlotPoolId); Pact Magic's are a pool of their own. */
const SLOT_POOL = /^spell-slot\.(\d+)$/u;
// The counters the bar always shows first, in this order; pools follow.
const ECONOMY_ORDER = ["economy.action", "economy.bonus-action", "economy.reaction", "economy.movement"];
/** The built-in economy's names (lang keys), from its one definition in config.mjs. */
const ECONOMY_LABELS: Record<string, string | undefined> = Object.fromEntries(Object.entries(
  (WILDPATH as {ECONOMY_RESOURCES: Record<string, {label?: string}>}).ECONOMY_RESOURCES).map(([id, resource]) => [id, resource.label]));
const GROUP_LABELS: Record<string, string> = {
  "action": "WILDPATH.ACTIONBAR.Group.action",
  "bonus-action": "WILDPATH.ACTIONBAR.Group.bonus",
  "reaction": "WILDPATH.ACTIONBAR.Group.reaction",
  "items": "WILDPATH.ACTIONBAR.Group.items",
  "spell-0": "WILDPATH.ACTIONBAR.Group.SpellsCantrips", "spell-1": "WILDPATH.ACTIONBAR.Group.SpellsFirst",
  "spell-2": "WILDPATH.ACTIONBAR.Group.SpellsSecond", "spell-3": "WILDPATH.ACTIONBAR.Group.SpellsThird",
  "spell-4": "WILDPATH.ACTIONBAR.Group.SpellsFourth", "spell-5": "WILDPATH.ACTIONBAR.Group.SpellsFifth",
  "spell-6": "WILDPATH.ACTIONBAR.Group.SpellsSixth", "spell-7": "WILDPATH.ACTIONBAR.Group.SpellsSeventh",
  "spell-8": "WILDPATH.ACTIONBAR.Group.SpellsEighth", "spell-9": "WILDPATH.ACTIONBAR.Group.SpellsNinth"
};
/** After the Actions by cost: spells by level, then magic items' Actions (Baldur's Gate 3's bar). */
export const EXTRA_GROUPS: readonly string[] = [...Array.from({length: 10}, (_, level) => `spell-${level}`), "items"];
const definitionOf = actionDefinitionFromAction as (item: unknown, options: Data) => {ok: boolean; definition?: Data | null};
interface PaymentOption {id: string; label?: string; paymentOptionId?: string; labelData?: Data; metadata?: {castingLevel?: number; slotLevel?: number; freeCastAs?: {name?: string}};
  resources?: Array<{resourceId?: string}>}
const discover = discoverActionConfigurationChoices as (options: Data) => {ok: boolean; requests?: Array<{id: string; type: string; options?: PaymentOption[];
  payment?: {unpayable?: Array<PaymentOption & {failure: Failure}>}}>};

/**
 * The group an Action is listed in, on the bar and the sheet: spells by level and magic items' Actions together (Baldur's
 * Gate 3); reactions stay with reactions, and the rest go by what they cost (`group`). `granted`: it is a magic item's.
 */
export function actionGroupOf({group, definition, granted=false}: {group: string; definition: Data | null | undefined; granted?: boolean}): string {
  if ( group === "reaction" ) return group;
  if ( granted ) return "items";
  const level = spellLevel(definition);
  return level === null ? group : `spell-${level}`;
}

/** A group's label, a lang key where it has one. */
export const actionGroupLabel = (id: string, fallback: string = id) => GROUP_LABELS[id] ?? fallback;

/** A spell's level on the bar, the one its scroll casts at (spellLevelOf); null for anything else. */
function spellLevel(definition: Data | null | undefined): number | null {
  if ( !(definition?.tags as string[] | undefined)?.includes("spell") ) return null;
  return spellLevelOf(definition);
}

const resourceIds = (payment: {resources?: Array<{resourceId?: string}>} | null | undefined) =>
  (payment?.resources ?? []).flatMap(resource => resource.resourceId ?? []);

/**
 * The slots a spell is cast with. `slots`, when the slot is its only choice: a button for each its creature has, by level,
 * with what it spends beside `cost`; one it can't pay with now says why (`unpaid`). `cheapest`: what the first of them spends.
 */
function slotChoices(item: unknown, actor: BarActor, cost: readonly string[], unpaid: (failures: readonly Failure[]) => Reason | null) {
  const actorSystem = actor.system;
  const definition = definitionOf(item, {actorSystem}).definition;
  const discovery = definition ? discover({definition, actorSystem, resources: economyResourcesFromActorResources(actorSystem ?? {}, slotTurnOf(actor))}) : null;
  const requests = discovery?.ok ? discovery.requests ?? [] : [];
  const request = requests.find(entry => (entry.type === "resource") && entry.options?.length);
  if ( !request ) return {slots: null, cheapest: []};
  const button = (option: PaymentOption) => ({choiceId: request.id, optionId: option.paymentOptionId ?? option.id,
    level: option.metadata?.slotLevel ?? option.metadata?.castingLevel ?? null, label: option.label ?? option.id,
    // Its button's text in place of its level (a Ritual).
    ...(option.metadata?.freeCastAs?.name ? {name: option.metadata.freeCastAs.name} : {}),
    labelData: option.labelData});
  const usable = request.options!.map(option => ({...button(option), spends: idList([...cost, ...resourceIds(option)])}));
  const spent = (request.payment?.unpayable ?? []).filter(option => resourceIds(option).some(id => id.startsWith("spell-slot.")))
    .map(option => ({...button(option), spends: "", lacks: (option.failure.code === "INSUFFICIENT_RESOURCE") ? idList(resourceIds(option)) : "", reason: unpaid([option.failure]) ?? {key: "WILDPATH.ACTIONBAR.Unavailable", name: ""}}));
  return {cheapest: resourceIds(request.options![0]), slots: (requests.length > 1) ? null
    : spent.length ? [...usable, ...spent].sort((a, b) => (a.level ?? 0) - (b.level ?? 0)) : usable};
}

/** Resource ids as one attribute of the bar: a homebrew pool's id may hold a space. */
export const idList = (ids: readonly string[]) => ids.map(encodeURIComponent).join(" ");

const signed = (value: number) => (value < 0 ? `${value}` : `+${value}`);
/** The shape of each turn counter's uses on the bar; every other counter's is a square. */
const TURN_ICONS: Record<string, string | undefined> = {"economy.action": "fa-circle", "economy.bonus-action": "fa-triangle", "economy.reaction": "fa-diamond"};
const takesView = (kind: string | null) => kind && {kind, icon: TURN_ICONS[`economy.${kind}`] ?? "fa-circle", label: ECONOMY_LABELS[`economy.${kind}`] ?? "WILDPATH.BUILDER.Costs.Free"};
/** The most uses a counter shows one by one; more are a number. */
const PIPS_AT_MOST = 4;

/** How a counter shows beside its number: its uses one by one when they are few (a full one is left), movement as a bar. */
function meterView({id, current, maximum}: ResourceView) {
  if ( !maximum ) return {};
  if ( id === "economy.movement" ) return {meter: Math.round(100 * current / maximum)};
  if ( maximum > PIPS_AT_MOST ) return {};
  return {pips: {icon: TURN_ICONS[id] ?? "fa-square", left: Array.from({length: maximum}, (_, index) => index < current)}};
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * How an Action's odds show: a badge with the chance (a range over several targets), and one tooltip line per target
 * as a lang key with its data. `mode` and `ability` are lang keys too.
 */
export function oddsView(entries: readonly OddsEntry[] = []) {
  if ( !entries.length ) return null;
  const percents = entries.map(entry => Math.round(entry.chance * 100));
  const [low, high] = [Math.min(...percents), Math.max(...percents)];
  return {
    badge: low === high ? `${low}%` : `${low}–${high}%`,
    lines: entries.map((entry, index) => {
      const mode = entry.rollMode === "normal" ? null : `WILDPATH.ODDS.Mode.${entry.rollMode}`;
      const reasons = entry.reasons?.length ? {reasons: entry.reasons} : {};
      if ( entry.kind === "attack" ) return {key: "WILDPATH.ODDS.Hit", mode, ability: null, ...reasons,
        data: {name: entry.name, chance: percents[index], modifier: signed(entry.modifier), defense: entry.defense}};
      // A target's check in a save's place, by its skill or ability.
      const check = entry.kind === "check";
      const ability = (check ? pickLabel(entry.ability) : null) ?? `WILDPATH.ABILITIES.${capitalize(String(entry.ability ?? ""))}`;
      // An automatic save that it fails (Stunned); one it can't fail shows its 0% like any other.
      return (entry.automatic && (entry.chance >= 1)) ? {key: check ? "WILDPATH.ODDS.AlwaysFailsCheck" : "WILDPATH.ODDS.AlwaysFails", mode: null, ability, data: {name: entry.name}}
        : {key: check ? "WILDPATH.ODDS.FailsCheck" : "WILDPATH.ODDS.Fails", mode, ability, ...reasons,
          data: {name: entry.name, chance: percents[index], dc: entry.dc, modifier: signed(entry.modifier)}};
    })
  };
}

/** Why a roll has Advantage and Disadvantage, a line for each: "Advantage: Prone, Reckless Attack". Plain text: escape it for HTML. */
export function reasonLines(reasons: OddsEntry["reasons"], i18n: {localize(key: string): string; format(key: string, data: Record<string, unknown>): string}) {
  return ["advantage", "disadvantage"].flatMap(mode => {
    const names = (reasons ?? []).filter(reason => reason.mode === mode).map(reason => i18n.localize(reason.name));
    return names.length ? [i18n.format(`WILDPATH.ODDS.Reason.${mode}`, {list: names.join(", ")})] : [];
  });
}

/** What the user knows of one target's defenses (`foundryKnownDefenses`): damage types per entry (none: all), conditions. */
export interface KnownDefenses {name: string; immunities: readonly string[][]; resistances: readonly string[][];
  vulnerabilities: readonly string[][]; conditions: readonly string[];
  /** Those that hold only against damage from some sources (a fall, a ranged weapon). */
  some?: Partial<Record<"immunities" | "resistances" | "vulnerabilities", readonly string[][]>>}

/**
 * One tooltip line per target, in words ("Goblin: immune to Poison, Poisoned; resistant to Fire"), or that it has none
 * (Know Your Enemy tells whether it has any). `damage` and `condition` name a type, `format` fills a lang key.
 */
export function knownDefensesLines(entries: readonly KnownDefenses[], {damage, condition, format}: {damage: (type: string) => string;
  condition: (id: string) => string; format: (key: string, data: Record<string, unknown>) => string}): string[] {
  return entries.map(entry => {
    const parts = defenseParts(entry, {damage, condition, format});
    return format(parts.length ? "WILDPATH.KNOWN.Line" : "WILDPATH.KNOWN.None", {name: entry.name, list: parts.join("; ")});
  });
}

/** A creature's defenses, a phrase for each kind it has: "immune to Poison, Poisoned", "resistant to Fire". */
export function defenseParts(entry: Omit<KnownDefenses, "name">, {damage, condition, format}: {damage: (type: string) => string;
  condition: (id: string) => string; format: (key: string, data: Record<string, unknown>) => string}): string[] {
  const typed = (types: readonly string[]) => (types.length ? types.map(damage).join(", ") : format("WILDPATH.KNOWN.All", {}));
  const listed = (kind: "immunities" | "resistances" | "vulnerabilities") => [...entry[kind].flatMap(types => (types.length ? types.map(damage) : typed(types))),
    ...(entry.some?.[kind] ?? []).map(types => format("WILDPATH.KNOWN.Some", {types: typed(types)}))];
  return ([["Immune", [...listed("immunities"), ...entry.conditions.map(condition)]], ["Resistant", listed("resistances")],
    ["Vulnerable", listed("vulnerabilities")]] as const).filter(([, list]) => list.length)
    .map(([key, list]) => format(`WILDPATH.KNOWN.${key}`, {list: [...new Set(list)].join(", ")}));
}

const policyView = (item: unknown) => ((asksBeforeRolls as (item: unknown) => boolean)(item) ? rollAskView(policyOf(item))
  : {id: policyOf(item), ...POLICY_VIEWS[policyOf(item) as keyof typeof POLICY_VIEWS]});

/** A creature's Legendary Resistance setting (When it matters by default), as its toggle shows it. */
function legendaryPolicy(actor: BarActor) {
  const policies = (actor.flags?.wildpath as {commonPolicies?: Data} | undefined)?.commonPolicies;
  return policyView({flags: {wildpath: {reactionPolicy: policies?.["legendary-resistance"]}}});
}

export function actionBarContext({actor, conditions=[], odds={}, common=[], localize=(key: string) => key, controller=null, place={}, movementAction=null,
  targetInRange=() => false, without=[]}: {actor: BarActor;
  /** Its effects the bar shows elsewhere (the concentration chip's own markers), by id. */
  without?: readonly string[]; conditions?: readonly ConditionDefinition[]; odds?: Record<string, readonly OddsEntry[]>; common?: readonly {id: string; weaponItem?: string}[];
  localize?: (key: string) => string; controller?: {uuid: string; system?: Data} | null; place?: Data;
  /** How its Token moves (its `movementAction`): the movement counter is of that Speed. */
  movementAction?: string | null;
  targetInRange?: (definition: Data) => boolean}) {
  const bar = viewModel({actor});
  const movement = bar.resources.find(resource => resource.id === "economy.movement");
  const moves = movementCounter(movementAction, actor as unknown as Parameters<typeof movementCounter>[1]);
  if ( movement && moves ) Object.assign(movement, moves, {depleted: (moves.current <= 0) && ((moves.maximum > 0) || movement.capped)});
  for ( const resource of bar.resources ) resource.label = localize(ECONOMY_LABELS[resource.id] ?? resource.label);
  const order = (resource: ResourceView) => {
    const index = ECONOMY_ORDER.indexOf(resource.id);
    return index < 0 ? ECONOMY_ORDER.length : index;
  };
  // Groups list their Actions by ref; the views carry the rest.
  const byRef = new Map(bar.actions.map(action => [action.ref, action]));
  const items = new Map([...(actor.items ?? [])].map(item => [item.id, item]));
  const commonById = new Map(common.map(action => [action.id, action]));
  // Which weapon action a common action is (its `weapon-action:<row>` tag), and its weapon: it stands beside that weapon's
  // own Action, not among the common actions as the Opportunity Attack does.
  const rowOf = (action: ActionView) => ((rawDefinition(action)?.tags ?? []) as string[]).find(tag => tag.startsWith("weapon-action:"));
  const weaponOf = (action: ActionView) => (rowOf(action) ? commonById.get(action.id ?? "")?.weaponItem ?? null : null);
  // A magic item's Action needs its item equipped and, when it needs attunement, attuned (as the authority checks).
  const sourceItem = (action: ActionView) => items.get(String((items.get(action.id ?? "")?.flags?.wildpath as Data | undefined)?.grantedBy ?? ""));
  const attunementAsked = (action: ActionView) => (items.get(action.id ?? "") as {system?: {definition?: {attunement?: string}}} | undefined)?.system?.definition?.attunement;
  const itemReady = (action: ActionView) => {
    const source = sourceItem(action);
    return !source || ((source.system?.active !== false) && attunementLets(source, attunementAsked(action)));
  };
  // What its definition requires of the creature (`requires`: Steady Aim, not moved this turn), as the authority checks.
  // A vehicle's Actions shown for a creature aboard (`controller`): what they require of its role (`aboard.crew`).
  // `place`: where its Token stands (`inBrightLight`, `environment.<tag>`), which the caller reads from the canvas, and
  // `targetInRange`: whether a creature the Action may target stands in its range (`eligibleTargetInRange`, read only then).
  const required = {...(requiresContext as (actor: unknown, options: {controller: unknown}) => Data)(actor, {controller}), ...place};
  // A spell barred only by its components (Silenced, a hold's bar) or its cost (a second Action spell after Action Surge)
  // stays usable while a cast option can drop them or pay it another way (Subtle, Quickened Spell: offered only while
  // affordable); the authority judges the cast as configured.
  const forbidden = (action: ActionView) => {
    const raw = rawDefinition(action) ?? null;
    if ( tooFarGone(raw, actor) ) return {reason: "WILDPATH.REFUSAL.Down"};
    const forbid = actor.forbiddingRule?.(raw) ?? null;
    const item = items.get(action.id ?? "");
    if ( !forbid || !raw || !item ) return forbid;
    const choices = (definitionOf(item, {actorSystem: actor.system}).definition?.configuration ?? []) as Data[];
    const lifts = (effect: Data) => ((effect?.type === "remove-components") && !actor.forbiddingRule?.({...raw, tags: withoutComponents(raw.tags)}))
      || ((effect?.type === "replace-cost") && !actor.forbiddingRule?.(withReplacedCosts(raw, effect)));
    return choices.some(choice => ((choice?.options ?? []) as Data[]).some(option => ((option?.effects ?? []) as Data[]).some(lifts))) ? null : forbid;
  };
  const requiresMet = (action: ActionView) => {
    if ( forbidden(action) || tooLongForCombat(rawDefinition(action), actor) || waitsForTurn(rawDefinition(action), actor, {controller}) ) return false;
    return meets(action)(rawDefinition(action)?.requires);
  };
  const meets = (action: ActionView) => (requires: unknown): boolean => !requires
    || (evaluatePredicate as (predicate: unknown, context: Data) => {ok: boolean})(requires,
      {...required, tags: rawDefinition(action)?.tags ?? [], get eligibleTargetInRange() { return targetInRange(rawDefinition(action) ?? {}); }}).ok;
  // A vehicle's Action at its crew member's own cost (`controllerCosts`, their Action): what that creature lacks, as the
  // authority pays it from them (foundryActionController); none without a controller or such a cost.
  const controllerPayment = (action: ActionView): Data | null => {
    const cost = controller ? actionDefinitionActivationCost({costs: rawDefinition(action)?.controllerCosts}) as {allOf?: unknown[]; anyOf?: unknown[]} : null;
    if ( !(cost?.allOf?.length || cost?.anyOf?.length) ) return null;
    return resolvePaymentOptions({cost, resources: economyResourcesFromActorResources(controller?.system ?? {})}) as Data;
  };
  const controllerShort = (action: ActionView): Failure[] => {
    const discovery = controllerPayment(action);
    if ( !discovery || (discovery.status === "available") ) return [];
    const failures = (discovery.failures as Array<Failure & {requirement?: {amount?: number}}> | undefined) ?? [{code: String(discovery.code)}];
    return failures.map(failure => ({...failure, amount: failure.requirement?.amount ?? null, payer: controller as BarActor}));
  };
  // The counters it spends as its button uses it, which the bar marks: its controller's for a controlled creature's
  // Action (the counters shown are the controller's), else its own default payment.
  const spendsOf = (action: ActionView) => (controller
    ? resourceIds((controllerPayment(action)?.options as Array<{resources?: Array<{resourceId?: string}>}> | undefined)?.[0])
    : resourceIds(action.payment?.options?.find(option => option.id === action.payment?.defaultOptionId)));
  // Every counter it may be paid with, usable or not: what choosing a counter shows. Not one whose own rule keeps it from
  // paying for this (Haste's extra Action).
  const pays = economyResourcesFromActorResources((controller ?? actor).system ?? {}) as Array<{id: string; paymentCapabilities: string[]}>;
  // The capabilities its button's own cost asks for: its controller's cost where it has one.
  const askedBy = (action: ActionView) => {
    const own = controller ? actionDefinitionActivationCost({costs: rawDefinition(action)?.controllerCosts}) as {allOf?: Array<{capability: string}>; anyOf?: Array<Array<{capability: string}>>} : null;
    const paid = [...(own?.allOf ?? []), ...(own?.anyOf ?? []).flat()].map(({capability}) => capability);
    return {own: paid, any: paid.length ? paid : (action.cost?.branches ?? []).flat().map(({capability}) => capability)};
  };
  // What of the turn it takes, for its button's mark: the counter it spends now, else what its cost asks; `free` for
  // nothing at all, null for only a pool's or movement. One that can't be used now (`enabled`) spends nothing, but isn't free.
  const takes = (action: ActionView, spent: readonly string[], enabled: boolean) => {
    const {any} = askedBy(action);
    if ( !any.length || (enabled && !controller && action.payment?.defaultOptionId && !spent.length) ) return "free";
    const paid = spent.length ? any.filter(capability => pays.some(({id, paymentCapabilities}) => spent.includes(id) && paymentCapabilities.includes(capability))) : any;
    const turn = ["action", "bonus-action", "reaction"];
    return turn.find(kind => spent.includes(`economy.${kind}`)) ?? turn.find(kind => paid.includes(kind)) ?? null;
  };
  const costsOf = (action: ActionView, spent: readonly string[]) => {
    const raw = rawDefinition(action);
    const asked = new Set(controller ? askedBy(action).own
      : [...askedBy(action).any,
        ...choiceCapabilities(spellLevel(raw) === null ? raw : definitionOf(items.get(action.id ?? ""), {actorSystem: actor.system}).definition)]);
    const kept = new Set((action.payment?.failures ?? []).flatMap(({code, resourceId}) =>
      ((code === "RESOURCE_RESTRICTION_FAILED") && !String(resourceId).startsWith("spell-slot.")) ? [resourceId] : []));
    return [...new Set([...pays.filter(({id, paymentCapabilities}) => !kept.has(id) && paymentCapabilities.some(capability => asked.has(capability))).map(({id}) => id), ...spent])];
  };
  const lacksOf = (failures: readonly Failure[]) => idList([...new Set(failures.flatMap(({code, resourceId}) => ((code === "INSUFFICIENT_RESOURCE") && resourceId) || []))]);
  const ready = (action: ActionView) => itemReady(action) && requiresMet(action) && !controllerShort(action).length;
  // In the game's language: "Stunned and Slowed", "Bonus Action or Action".
  const listed = (names: readonly string[], type: "conjunction" | "disjunction") => {
    const lang = (globalThis as {game?: {i18n?: {lang?: string}}}).game?.i18n?.lang ?? "en";
    return new Intl.ListFormat(lang, {type}).format(names);
  };
  // Each looked up once: a Stunned creature's every Action asks.
  const capped = new Map<string, string>();
  const capNames = (creature: BarActor, id: string) => {
    const key = `${creature === actor}:${id}`;
    if ( !capped.has(key) ) capped.set(key, listed((creature.resourceCapNames?.(id) ?? []).map(localize), "conjunction"));
    return capped.get(key)!;
  };
  const resourceLabels = new Map(bar.resources.map(resource => [resource.id, resource.label]));
  // What can't be paid, in words: what blocks it, what has run out ("no 3rd-level slot left") or how much is missing; null for neither.
  const unpaid = (failures: readonly Failure[]): Reason | null => {
    // It has slots, all too low to summon anything.
    if ( failures.some(({code}) => code === "SUMMONS_NOTHING") ) return {key: "WILDPATH.REFUSAL.SummonsNothing", name: ""};
    // A slot is left, but a spell was cast with one this turn (the only limit on what a slot pays for).
    if ( failures.some(({code, resourceId}) => (code === "RESOURCE_RESTRICTION_FAILED") && String(resourceId).startsWith("spell-slot.")) ) {
      return {key: "WILDPATH.ACTIONBAR.Reason.SlotThisTurn", name: ""};
    }
    const lacking = failures.filter(({code}) => code === "INSUFFICIENT_RESOURCE").map(({resourceId, amount, payer=actor}) => {
      const id = String(resourceId);
      return {id, payer, capId: CAP_IDS[id] ?? id, need: Number(amount) || 0, label: resourceLabels.get(id) ?? localize(ECONOMY_LABELS[id] ?? id)};
    });
    const either = (entries: typeof lacking) => listed([...new Set(entries.map(({label}) => label))], "disjunction");
    // Something leaves its creature none of it (Stunned): that, not that it is spent.
    const blocked = lacking.filter(({payer, capId}) => ((payer.system?.resourceCaps as Record<string, number> | undefined)?.[capId] === 0) && capNames(payer, capId));
    if ( blocked.length ) return {key: "WILDPATH.ACTIONBAR.Blocked", name: either(blocked), by: capNames(blocked[0]!.payer, blocked[0]!.capId)};
    const leftOf = ({id, payer}: typeof lacking[number]) =>
      (economyResourcesFromActorResources(payer.system ?? {}) as Array<{id: string; current: number}>).find(resource => resource.id === id)?.current ?? 0;
    const short = lacking.map(entry => ({...entry, left: leftOf(entry)}));
    // "No Bonus Action or Action left": neither is left, true whether either or both would pay.
    const empty = short.filter(({left}) => !left);
    if ( empty.length ) return {key: "WILDPATH.ACTIONBAR.Reason.Spent", name: either(empty)};
    const [least] = short.sort((a, b) => a.need - b.need);
    return least ? {key: "WILDPATH.ACTIONBAR.Reason.TooFew", name: least.label, need: least.need, left: least.left} : null;
  };
  // Why it is not available, in words: its item is not ready, or what it can't pay.
  const reason = (action: ActionView): Reason => {
    if ( !itemReady(action) ) return {key: attunementAsked(action) === "unattuned" ? "WILDPATH.REFUSAL.EquipUnattuned" : "WILDPATH.ACTIONBAR.Reason.ItemNotReady", name: sourceItem(action)?.name ?? ""};
    const forbid = forbidden(action);
    if ( forbid ) return {key: forbid.reason ?? "WILDPATH.REFUSAL.Forbidden", name: actor.name ?? "", by: forbid.name ?? ""};
    if ( tooLongForCombat(rawDefinition(action), actor) ) return {key: "WILDPATH.REFUSAL.LongUse", name: action.label};
    if ( waitsForTurn(rawDefinition(action), actor, {controller}) ) return {key: "WILDPATH.ACTIONBAR.Reason.OwnTurn", name: ""};
    if ( !requiresMet(action) ) return {
      key: requiresReason(rawDefinition(action), meets(action)) ?? "WILDPATH.ACTIONBAR.Reason.Requires", name: ""};
    if ( action.payment?.unpaidReason && action.payment.failures?.length ) return {key: action.payment.unpaidReason, name: ""};
    const failures = [...(action.payment?.failures ?? []), ...controllerShort(action)];
    const why = unpaid(failures);
    if ( why ) return why;
    // Nothing it has can pay it (no spell slot of any level): the choice it can't pay by name (a lang key from the Action
    // Builder, or its own words), else its cost.
    if ( action.payment?.unpaidChoice ) return {key: "WILDPATH.ACTIONBAR.Reason.NoResource", name: localize(action.payment.unpaidChoice)};
    return failures.length ? {key: "WILDPATH.ACTIONBAR.Reason.CantPay", name: ""} : {key: "WILDPATH.ACTIONBAR.Unavailable", name: ""};
  };
  // A common action's own (Hide's place requirement), as the authority checks it.
  const rawDefinition = (action: ActionView) => ((items.get(action.id ?? "") ?? commonById.get(action.id ?? "")) as
    {system?: {definition?: Data}} | undefined)?.system?.definition;
  const placeOf = (group: string, action: ActionView) =>
    actionGroupOf({group, definition: rawDefinition(action), granted: sourceItem(action)?.type === "gear"});
  const view = (groupId: string) => (action: ActionView): BarEntry => {
    const enabled = action.enabled && ready(action);
    const cost = enabled ? spendsOf(action) : [];
    // A spell with a slot to choose, while usable.
    const slot = (((spellLevel(rawDefinition(action)) ?? 0) > 0) && enabled) ? slotChoices(items.get(action.id ?? ""), actor, cost, unpaid) : null;
    const weaponActions = itemReady(action) ? weaponActionViews().filter(entry => action.id && (weaponOf(entry) === action.id)).map(view(groupId)) : [];
    return {id: action.id, label: action.label,
    img: action.img ?? "icons/svg/sword.svg", enabled,
    disabledCode: itemReady(action) ? (requiresMet(action) ? (action.disabledCode ?? controllerShort(action)[0]?.code ?? null)
      : "REQUIRES_NOT_MET") : "ITEM_NOT_READY",
    ...(enabled ? {} : {reason: reason(action)}),
    odds: oddsView(odds[action.id ?? ""] ?? []),
    // What it spends, its cheapest slot included (idList).
    spends: idList([...cost, ...(controller ? [] : (slot?.cheapest ?? []))]),
    // Choosing a counter shows the weapon with any of its weapon actions that spends it.
    costs: [...new Set([idList(costsOf(action, cost)), ...weaponActions.map(({costs}) => costs)].join(" ").split(" ").filter(Boolean))].join(" "),
    ...(weaponActions.length ? {weaponActions} : {}),
    takes: takesView(takes(action, cost, enabled)),
    // The counters it can't be used for want of; a vehicle's own aren't shown.
    lacks: enabled ? "" : lacksOf(controller ? controllerShort(action) : (action.payment?.failures ?? [])),
    // A spell whose only choice is its slot: one button per slot level its creature has.
    ...(slot ? {slots: slot.slots} : {}),
    // A reaction's Always / Ask / Never setting (a common reaction's is on its own Action), and that of any other Action
    // whose setting is read (a smite's Bonus Action after a hit, a turn-end offer).
    ...(((action.group === "reaction") || holds(items.get(action.id ?? "")))
      ? {policy: policyView(items.get(action.id ?? "") ?? commonById.get(action.id ?? ""))} : {})};
  };
  const holds = (item: unknown) => !!item && (holdsReactionPolicy as (item: unknown, items: unknown[]) => boolean)(item, [...items.values()]);
  // The settings of what is no Action, so no button shows them (Portent's dice, a feature's reaction), with the reactions.
  const settings = controller ? [] : [...items.values()].filter(item => (item.type !== "action") && (item.system?.active !== false) && holds(item))
    .map(item => ({id: item.id ?? null, label: item.name ?? "", img: (item as {img?: string}).img ?? "icons/svg/aura.svg", enabled: true, setting: true,
      odds: null, spends: "", costs: "", policy: policyView(item)}));
  // The actions every creature has come last, in their own group (Baldur's Gate 3's common actions).
  const commonActions = common.length ? viewModel({actor, actions: common}).actions : [];
  const ownGroup = commonActions.filter(action => !weaponOf(action));
  // A weapon with several forms (a Longsword's two-handed attack) has each once: beside its two-handed form, which hits
  // hardest, while its creature can use that (no Shield), else beside its first.
  let onForms: ActionView[] | null = null;
  const weaponActionViews = () => (onForms ??= commonActions.filter(action => {
    const weapon = items.get(weaponOf(action) ?? "");
    if ( !weapon ) return false;
    const forms = new Set((weaponForms as (item: unknown, items: unknown[]) => Array<{id?: string | null}>)(weapon, [...items.values()]).map(({id}) => id));
    const same = commonActions.filter(other => forms.has(weaponOf(other)) && (rowOf(other) === rowOf(action)));
    return action === (same.find(other => ((rawDefinition(other)?.attack as {properties?: string[]} | undefined)?.properties ?? []).includes("two-handed")
      && !forbidden(other)) ?? same[0]);
  }));
  // What lowers a counter, by name where its creature can tell.
  const capView = (resource: ResourceView) => {
    const by = capNames(actor, resource.source?.slug ?? resource.id);
    return {key: !by ? "WILDPATH.ACTIONBAR.Capped" : resource.maximum ? "WILDPATH.ACTIONBAR.LoweredBy" : "WILDPATH.ACTIONBAR.Blocked", name: resource.label, by};
  };
  if ( settings.length && !bar.groups.some(group => group.id === "reaction") ) {
    // After the turn's other Actions, where the reactions of any creature are.
    const before = bar.groups.filter(group => ["action", "bonus-action"].includes(group.id)).length;
    bar.groups.splice(before, 0, {id: "reaction", label: "reaction", actions: []});
  }
  const resources = [...bar.resources].sort((a, b) => order(a) - order(b)).map(resource => ({id: resource.id, label: resource.label,
    current: resource.current, maximum: resource.maximum, depleted: resource.depleted, capped: resource.capped,
    ...meterView(resource),
    ...(resource.capped ? {cap: capView(resource)} : {}),
    // Legendary Resistance has a setting like a reaction's: the creature's own, as a common reaction's is.
    ...(resource.id === "legendary-resistance" ? {policy: legendaryPolicy(actor)} : {})}));
  const ofTurn = (id: string) => ECONOMY_ORDER.includes(id);
  const health = (actor.system?.resources as {health?: {value?: number; max?: number; temp?: number}} | undefined)?.health;
  return {
    name: actor.name ?? bar.actorName ?? "",
    img: actor.img ?? null,
    health: health ? {value: Number(health.value) || 0, max: Number(health.max) || 0, temp: Number(health.temp) || 0} : null,
    deathSaves: health && !((Number(health.value) || 0) > 0) && savesForDeath(actor) ? deathSavesView(actor.system) : null,
    resources,
    // As the bar lays them out: what each turn gives, the spell slots as one entry, and the other pools.
    counters: {
      turn: resources.filter(({id}) => ofTurn(id)),
      slots: resources.flatMap(resource => {
        const level = SLOT_POOL.exec(resource.id)?.[1];
        return level ? [{...resource, level}] : [];
      }),
      pools: resources.filter(({id}) => !ofTurn(id) && !SLOT_POOL.test(id) && !isWeaponActionPool(id))
    },
    groups: [...[...bar.groups.map(group => group.id), ...EXTRA_GROUPS].flatMap(groupId => {
      // An unprepared spell is not on the bar (Baldur's Gate 3) unless it can be cast so (Ritual Adept); the sheet prepares it.
      // Nor is an Action switched off, as a replaced cantrip is, or a weapon its creature can't use in the form it has.
      const actions = bar.groups.flatMap(group => group.actions.flatMap(ref => byRef.get(ref) ?? [])
        .filter(action => (placeOf(group.id, action) === groupId) && !barredUnprepared(items.get(action.id ?? ""))
          && !switchedOffReason(items.get(action.id ?? "")) && !weaponLostToForm(items.get(action.id ?? ""), actor)));
      const label = actionGroupLabel(groupId, bar.groups.find(group => group.id === groupId)?.label);
      const views = [...actions.map(view(groupId)), ...((groupId === "reaction") ? settings : [])];
      return views.length ? [{id: groupId, label, actions: views as BarEntry[]}] : [];
    }),
    ...(ownGroup.length ? [{id: "common", label: "WILDPATH.ACTIONBAR.Group.common", actions: ownGroup.map(view("common"))}] : [])],
    conditions: activeEffectViews(actor.effects ?? [], conditions, {without})
  };
}

/**
 * Why `action` can't be used now, as its bar button says (its reason's lang key and data); null when it can, or when
 * the bar does not show it. Item#use asks this before any dialog or canvas pick; the authority still checks at commit.
 * An Action that is not one of the creature's Items is a common action (Dash, Grapple). `targetInRange`: as the bar's,
 * from the creature's Token (Sway Rats' `eligibleTargetInRange`); without it none is. `place`: where that Token stands, as the bar's.
 */
export function actionUnavailableReason({actor, action, controller=null, localize=(key: string) => key, targetInRange=() => false, place={}}: {actor: BarActor;
  action: {id?: string | null}; place?: Data; controller?: {uuid: string; system?: Data} | null; localize?: (key: string) => string;
  targetInRange?: (definition: Data) => boolean}) {
  const id = String(action.id ?? "");
  const owned = [...(actor.items ?? [])].some(item => item.id === id);
  const context = actionBarContext({actor, controller, localize, common: owned ? [] : [{...action, id}], targetInRange, place});
  const entry = context.groups.flatMap(group => group.actions.flatMap(view => [view, ...(view.weaponActions ?? [])])).find(view => view.id === id);
  return (entry && !entry.enabled) ? (entry.reason ?? null) : null;
}

/** The creatures this client's user makes knock out whom their melee attacks drop, by uuid; for the session, off at first. */
const knockingOut = new Set<string>();
export const knocksOut = (actorUuid: string) => knockingOut.has(actorUuid);
/** Turn "Knock out" on or off for one creature. */
export function toggleKnockOut(actorUuid: string) {
  if ( !knockingOut.delete(actorUuid) ) knockingOut.add(actorUuid);
}
