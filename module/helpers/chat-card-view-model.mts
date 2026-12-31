/**
 * Chat card data for a completed resolution. The input is the public result projection with the rolls every reader of
 * the card may see (`projectResolutionResultForCard`: all of them on a card only GMs read, public ones on a
 * public card). This view model is an allow-list over that projection.
 */

import type {RollDetails} from "./roll-details.mjs";

interface PublicRef {
  readonly id?: string | null;
  readonly tokenId?: string | null;
  readonly tokenRef?: string | null;
  readonly uuid?: string | null;
  readonly actorRef?: string | null;
  readonly name?: string | null;
  readonly label?: string | null;
}

interface ContestEntry {
  readonly target?: PublicRef | null;
  readonly hit?: boolean | null;
  /** A hit that landed on a duplicate instead (Mirror Image). */
  readonly decoy?: boolean | null;
  readonly critical?: boolean | null;
  readonly success?: boolean | null;
  /** A failure the creature chose to turn into a success (Legendary Resistance). */
  readonly succeededInstead?: boolean | null;
  /** What turned it (Ring of Evasion), when a feature or item did. */
  readonly succeededBy?: string | null;
  /** An ability check its target made in a save's place. */
  readonly check?: boolean | null;
}

/**
 * What a roll is (multiplayer-authority's `rollLabel`): a card key, and a damage type for damage; for one of several creatures' saves, whose it is
 * (`creature`); for a die or number an offer added to a test, the offer's name and the test's new total.
 */
export interface RollLabel {
  readonly key: string;
  readonly damageType?: string;
  readonly creature?: string;
  readonly name?: string;
  readonly total?: number;
}

interface PublicRoll {
  /** Where its number came from, when this card's readers may know (roll-details.mts). */
  readonly details?: RollDetails | null;
  readonly foundryRoll?: Readonly<Record<string, unknown>> | null;
  readonly label?: RollLabel | null;
  readonly formula?: string | null;
  readonly total?: number | null;
}

export interface PublicResolutionResult {
  readonly resolutionId?: string | null;
  readonly status?: string | null;
  readonly action?: PublicRef | null;
  /** The acting creature; its `tokenRef` is the Token the authority resolved it from. */
  readonly source?: PublicRef | null;
  readonly targets?: readonly PublicRef[];
  readonly outcomes?: {
    readonly attack?: {readonly results?: readonly ContestEntry[]} | null;
    readonly save?: {readonly results?: readonly ContestEntry[]} | null;
    /** `counters`: a success stopped the Action it answers (Slow's d20 before a spell). */
    readonly check?: {readonly success?: boolean; readonly counters?: boolean} | null;
    readonly zeroHp?: readonly {readonly target?: PublicRef | null; readonly name?: string | null}[];
    /** Each concentration check's creature and whether it kept its concentration. */
    readonly concentration?: readonly {readonly target?: PublicRef | null; readonly kept?: boolean}[];
    readonly cover?: readonly {readonly target?: PublicRef | null; readonly degree?: string | null}[];
    /** The targets the Action did nothing to (`Unaffected`). */
    readonly unaffected?: readonly PublicRef[];
    /** The targets a reaction left with no damage at all (Shield against Magic Missile). */
    readonly stopped?: readonly PublicRef[];
    /** Whose damage another creature took instead (`to`: Arrow-Catching Shield). */
    readonly redirected?: readonly {readonly target?: PublicRef | null; readonly to?: PublicRef | null}[];
    /** It was used with no confirmed target; `dc` its save DC, when shown; `area` the lasting area it was aimed at. */
    readonly untargeted?: {readonly dc?: number | null; readonly area?: string} | null;
    /** Each target given more than one of the Action's instances, and how many (Magic Missile's darts). */
    readonly shares?: readonly {readonly target?: PublicRef | null; readonly count?: number}[];
    /** What it gave to (above 0) or took from its targets' pools, by the pool's id. */
    readonly pools?: readonly {readonly target?: PublicRef | null; readonly resourceId?: string | null; readonly change?: number}[];
    readonly effects?: readonly {readonly target?: PublicRef | null; readonly conditionId?: string | null; readonly name?: string | null;
      readonly removed?: boolean | null}[];
  };
  readonly rolls?: readonly PublicRoll[];
}

export const CHAT_OUTCOME_KEYS = Object.freeze({
  hit: "WILDPATH.CHAT.Outcome.Hit",
  critical: "WILDPATH.CHAT.Outcome.Critical",
  miss: "WILDPATH.CHAT.Outcome.Miss",
  decoy: "WILDPATH.CHAT.Outcome.Decoy",
  saveSuccess: "WILDPATH.CHAT.Outcome.SaveSuccess",
  saveFailure: "WILDPATH.CHAT.Outcome.SaveFailure",
  legendaryResistance: "WILDPATH.CHAT.Outcome.LegendaryResistance",
  succeededInstead: "WILDPATH.CHAT.Outcome.SucceededInstead",
  staysUp: "WILDPATH.CHAT.Outcome.StaysUp",
  concentrationKept: "WILDPATH.CHAT.Outcome.ConcentrationKept",
  concentrationLost: "WILDPATH.CHAT.Outcome.ConcentrationLost",
  half: "WILDPATH.COVER.half",
  threeQuarters: "WILDPATH.COVER.threeQuarters",
  immune: "WILDPATH.CHAT.Outcome.Immune",
  unaffected: "WILDPATH.CHAT.Outcome.Unaffected",
  noDamage: "WILDPATH.CHAT.Outcome.NoDamage",
  redirected: "WILDPATH.CHAT.Outcome.Redirected",
  share: "WILDPATH.CHAT.Outcome.Share",
  shareHint: "WILDPATH.CHAT.Outcome.ShareHint",
  checkSuccess: "WILDPATH.CHAT.Outcome.CheckSuccess",
  checkFailure: "WILDPATH.CHAT.Outcome.CheckFailure",
  countered: "WILDPATH.CHAT.Outcome.Countered",
  notCountered: "WILDPATH.CHAT.Outcome.NotCountered",
  someHit: "WILDPATH.CHAT.Outcome.SomeHit",
  untargeted: "WILDPATH.CHAT.Outcome.Untargeted",
  untargetedSave: "WILDPATH.CHAT.Outcome.UntargetedSave",
  emptyArea: "WILDPATH.CHAT.Outcome.EmptyArea",
  aimedArea: "WILDPATH.CHAT.Outcome.AimedArea",
  poolGained: "WILDPATH.CHAT.Outcome.PoolGained",
  poolLost: "WILDPATH.CHAT.Outcome.PoolLost"
});

/** A lang key plus a tone: whether the roll behind the outcome succeeded; `name` fills the key's {name}. */
export interface CardOutcome {
  readonly label: string;
  readonly tone: "success" | "failure";
  readonly name?: string;
}

export interface ResolutionCardTarget {
  readonly name: string | null;
  /** For hover/click to the Token; only named (not hidden) targets are linked. */
  readonly uuid: string | null;
  readonly attack: CardOutcome | null;
  readonly save: CardOutcome | null;
  /** How many of several attacks at it hit, when some did and some did not (Scorching Ray's rays). */
  readonly hits?: {readonly label: string; readonly count: number; readonly total: number} | null;
  /** What kept it up at 0 Hit Points (Relentless Endurance), by name. */
  readonly staysUp?: {readonly label: string; readonly name: string} | null;
  /** Whether its concentration check kept its concentration; lost if any of its checks (one per hit) failed. */
  readonly concentration?: CardOutcome | null;
  /** Its cover against the Action ("Half cover"). */
  readonly cover?: {readonly label: string} | null;
  /** The Action did nothing to it (`Unaffected`): it was targeted, and the Action spent. */
  readonly unaffected?: {readonly label: string} | null;
  readonly stopped?: {readonly label: string} | null;
  /** Who took its damage instead, by name ("Redirected to Catcher"). */
  readonly redirected?: {readonly label: string; readonly name: string} | null;
  /** How many of the Action's instances were sent at it, when more than one ("×3": three darts); `hint` names the count. */
  readonly share?: {readonly label: string; readonly hint: string; readonly count: number} | null;
  /** What the Action gave to or took from its pools; `name`, the pool's, is the card adapter's to fill. */
  readonly pools?: readonly {readonly label: string; readonly resourceId: string; readonly amount: number; readonly name?: string}[];
  /** The conditions and effects the Action gave it (or ended): a condition's lang key, an effect's own name. */
  readonly effects?: readonly {readonly label: string; readonly conditionId: string | null; readonly removed: boolean}[];
}

export interface ResolutionCardView {
  readonly resolutionId: string | null;
  readonly actionName: string | null;
  /** The acting creature's own check, if the Action has one. */
  readonly check: CardOutcome | null;
  /** Said when it was used with no confirmed target: its rolls were applied to nobody. */
  readonly untargeted?: {readonly label: string; readonly dc: number | null; readonly area?: string};
  readonly targets: readonly ResolutionCardTarget[];
  readonly rolls: readonly Readonly<Record<string, unknown>>[];
  /** Each of `rolls`' label, in the same order (null for one without). */
  readonly rollLabels: readonly (RollLabel | null)[];
  /** Each of `rolls`' details, in the same order; left out when none has any. */
  readonly rollDetails?: readonly (RollDetails | null)[];
  /** Public rolls entered by hand (physical or manual dice): no Foundry Roll exists to render. */
  readonly enteredRolls: readonly {readonly formula: string | null; readonly total: number; readonly label: RollLabel | null; readonly details?: RollDetails}[];
}

export function createResolutionCardViewModel(result: PublicResolutionResult,
  {conditionNames = {}}: {conditionNames?: Readonly<Record<string, string>>} = {}): ResolutionCardView {
  const attack = result.outcomes?.attack?.results ?? [];
  const save = result.outcomes?.save?.results ?? [];
  return {
    resolutionId: result.resolutionId ?? null,
    actionName: textOrNull(result.action?.name ?? result.action?.label),
    check: !result.outcomes?.check ? null : checkOutcome(result.outcomes.check),
    ...(result.outcomes?.untargeted ? {untargeted: {dc: result.outcomes.untargeted.dc ?? null,
      ...(result.outcomes.untargeted.area ? {area: result.outcomes.untargeted.area, label: CHAT_OUTCOME_KEYS.aimedArea} : {label: (result.outcomes.untargeted.dc == null) ? CHAT_OUTCOME_KEYS.untargeted : CHAT_OUTCOME_KEYS.untargetedSave})}} : {}),
    // A target the Action did nothing to is no longer among its targets, but is still named.
    targets: [...(result.targets ?? []), ...(result.outcomes?.unaffected ?? [])
      .filter(spared => !(result.targets ?? []).some(target => sameTarget(spared, target)))].map(target => {
      // Several attacks at one creature (Scorching Ray's rays): its best, so a creature any of them hit shows the hit.
      const attacks = attack.filter(entry => sameTarget(entry.target, target));
      const hits = attacks.filter(entry => entry.hit).length;
      const attackEntry = attacks.reduce<ContestEntry | undefined>((best, entry) => ((!best || (attackRank(entry) > attackRank(best))) ? entry : best), undefined);
      const saveEntry = save.find(entry => sameTarget(entry.target, target));
      const kept = (result.outcomes?.zeroHp ?? []).find(entry => sameTarget(entry.target, target));
      const checks = (result.outcomes?.concentration ?? []).filter(entry => sameTarget(entry.target, target));
      const covered = (result.outcomes?.cover ?? []).find(entry => sameTarget(entry.target, target));
      const coverKey = covered?.degree ? (CHAT_OUTCOME_KEYS as Record<string, string>)[covered.degree] : null;
      const effects = (result.outcomes?.effects ?? []).filter(entry => sameTarget(entry.target, target)).flatMap(entry => {
        const label = textOrNull(entry.name) ?? (entry.conditionId ? (conditionNames[entry.conditionId] ?? entry.conditionId) : null);
        return label ? [{label, conditionId: textOrNull(entry.conditionId), removed: entry.removed === true}] : [];
      });
      const pools = (result.outcomes?.pools ?? []).filter(entry => sameTarget(entry.target, target)).flatMap(({resourceId, change = 0}) =>
        ((resourceId && change) ? [{label: (change > 0) ? CHAT_OUTCOME_KEYS.poolGained : CHAT_OUTCOME_KEYS.poolLost, resourceId, amount: Math.abs(change)}] : []));
      const name = textOrNull(target.name);
      const redirectedTo = textOrNull((result.outcomes?.redirected ?? []).find(entry => sameTarget(entry.target, target))?.to?.name);
      const share = (result.outcomes?.shares ?? []).find(entry => sameTarget(entry.target, target))?.count ?? 0;
      return {
        name,
        uuid: name ? textOrNull(target.uuid ?? target.actorRef) : null,
        attack: attackEntry ? attackOutcome(attackEntry) : null,
        save: saveEntry ? saveOutcome(saveEntry) : null,
        ...((hits && (hits < attacks.length)) ? {hits: {label: CHAT_OUTCOME_KEYS.someHit, count: hits, total: attacks.length}} : {}),
        ...(kept ? {staysUp: {label: CHAT_OUTCOME_KEYS.staysUp, name: textOrNull(kept.name) ?? ""}} : {}),
        ...(checks.length ? {concentration: checks.every(entry => entry.kept === true)
          ? {label: CHAT_OUTCOME_KEYS.concentrationKept, tone: "success"} : {label: CHAT_OUTCOME_KEYS.concentrationLost, tone: "failure"}} : {}),
        ...(coverKey ? {cover: {label: coverKey}} : {}),
        ...((result.outcomes?.unaffected ?? []).some(spared => sameTarget(spared, target))
          ? {unaffected: {label: CHAT_OUTCOME_KEYS.unaffected}} : {}),
        ...((result.outcomes?.stopped ?? []).some(spared => sameTarget(spared, target)) ? {stopped: {label: CHAT_OUTCOME_KEYS.noDamage}} : {}),
        ...(redirectedTo ? {redirected: {label: CHAT_OUTCOME_KEYS.redirected, name: redirectedTo}} : {}),
        ...((share > 1) ? {share: {label: CHAT_OUTCOME_KEYS.share, hint: CHAT_OUTCOME_KEYS.shareHint, count: share}} : {}),
        ...(pools.length ? {pools} : {}),
        ...(effects.length ? {effects} : {})
      };
    }),
    rolls: (result.rolls ?? []).flatMap(roll => (roll.foundryRoll ? [roll.foundryRoll] : [])),
    rollLabels: (result.rolls ?? []).flatMap(roll => (roll.foundryRoll ? [roll.label ?? null] : [])),
    ...((result.rolls ?? []).some(roll => roll.foundryRoll && roll.details) ? {rollDetails: (result.rolls ?? [])
      .flatMap(roll => (roll.foundryRoll ? [roll.details ?? null] : []))} : {}),
    enteredRolls: (result.rolls ?? []).flatMap(roll => (!roll.foundryRoll && Number.isFinite(roll.total)
      ? [{formula: textOrNull(roll.formula), total: roll.total as number, label: roll.label ?? null, ...(roll.details ? {details: roll.details} : {})}] : []))
  };
}

export interface ChatVisibility {
  readonly whisper: readonly string[];
  readonly blind: boolean;
}

/**
 * Whisper recipients for a message mode (`CONFIG.ChatMessage.modes`). The authority creates the
 * card, so `self` must name the initiator: `ChatMessage.applyMode` would whisper to the GM.
 * Unknown modes fall back to public, as Foundry does for an unrecognized mode.
 */
export function chatVisibilityForMode(mode: unknown,
  {initiatorUserId=null, gmUserIds=[]}: {initiatorUserId?: string | null; gmUserIds?: readonly string[]}={}): ChatVisibility {
  switch ( mode ) {
    case "gm": return {whisper: [...gmUserIds], blind: false};
    case "blind": return {whisper: [...gmUserIds], blind: true};
    case "self": return {whisper: initiatorUserId ? [initiatorUserId] : [...gmUserIds], blind: false};
    default: return {whisper: [], blind: false};
  }
}

/** The acting creature's own check; one that decides whether another Action is stopped says that instead. */
function checkOutcome({success, counters}: {readonly success?: boolean; readonly counters?: boolean}): CardOutcome {
  const key = counters ? (success ? "countered" : "notCountered") : (success ? "checkSuccess" : "checkFailure");
  return {label: CHAT_OUTCOME_KEYS[key], tone: success ? "success" : "failure"};
}

function attackOutcome(entry: ContestEntry): CardOutcome {
  if ( entry.decoy ) return {label: CHAT_OUTCOME_KEYS.decoy, tone: "failure"};
  if ( !entry.hit ) return {label: CHAT_OUTCOME_KEYS.miss, tone: "failure"};
  return {label: entry.critical ? CHAT_OUTCOME_KEYS.critical : CHAT_OUTCOME_KEYS.hit, tone: "success"};
}

const attackRank = (entry: ContestEntry) => (entry.hit ? (entry.critical ? 3 : 2) : (entry.decoy ? 1 : 0));

function saveOutcome(entry: ContestEntry): CardOutcome {
  const by = textOrNull(entry.succeededBy);
  if ( entry.success && entry.succeededInstead ) return by ? {label: CHAT_OUTCOME_KEYS.succeededInstead, tone: "success", name: by}
    : {label: CHAT_OUTCOME_KEYS.legendaryResistance, tone: "success"};
  if ( entry.check ) return entry.success ? {label: CHAT_OUTCOME_KEYS.checkSuccess, tone: "success"} : {label: CHAT_OUTCOME_KEYS.checkFailure, tone: "failure"};
  return entry.success
    ? {label: CHAT_OUTCOME_KEYS.saveSuccess, tone: "success"}
    : {label: CHAT_OUTCOME_KEYS.saveFailure, tone: "failure"};
}

function sameTarget(left: PublicRef | null | undefined, right: PublicRef): boolean {
  if ( !left ) return false;
  // Its Token first: a Token's synthetic Actor and the Token itself are refs to the same creature.
  if ( left.tokenId && right.tokenId ) return left.tokenId === right.tokenId;
  if ( left.actorRef && right.actorRef ) return left.actorRef === right.actorRef;
  return !!left.id && left.id === right.id;
}

function textOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

/** A roll stays open to a reroll (Portent, Heroic Inspiration) for ten minutes: older cards in the log get no buttons. */
export const RECENT_ROLL_MS = 10 * 60 * 1000;
export function isRecentRoll(message: {timestamp?: number}, now = Date.now()): boolean {
  return (now - (Number(message?.timestamp) || 0)) < RECENT_ROLL_MS;
}

/** Cards a claim is under way for on this client: a card's own flags change only once its update returns. */
const claimingCards = new Set<string>();

/**
 * Run `claim` as the only claim of the roll card `message` on this client (any spender: Portent, Heroic Inspiration),
 * or resolve null without running it while another claim of that card is under way. `claim` reads the card's flags
 * itself, so a claim that ran before it is seen.
 */
export async function claimCard<T>(message: {id: string}, claim: () => Promise<T>): Promise<T | null> {
  if ( claimingCards.has(message.id) ) return null;
  claimingCards.add(message.id);
  try {
    return await claim();
  } finally {
    claimingCards.delete(message.id);
  }
}
