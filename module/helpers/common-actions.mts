/**
 * The 2024 actions every creature has, after Baldur's Gate 3's common actions: Dash, Disengage, Dodge, Hide,
 * Grapple, Shove, an Unarmed Strike, an improvised weapon, and the Opportunity Attack reaction. They are not Items. The authority builds
 * each from its id (an intent's `actionRef: "common:dash"`), so a client can name one but never supply its rules,
 * and no creature carries copies.
 */
import {actionDefinitionActivationCost, actionDefinitionFromAction} from "./action-definitions.mjs";
import {actorAbilityModifier, actorProficiencyBonus, resolveActorCheckStatistic, skillProficiency} from "./combat-statistics.mjs";
import {movementTurn, readiedFor} from "./combat.mjs";
import {damageTypeKey} from "./damage-type-label.mjs";
import {isDying} from "./death-saves.mjs";
import {shownName, sourceRefDocument} from "./effect-sources.mjs";
import {bonusJumpDistance, canJump} from "../adapters/foundry-v14-jump.mjs";
import {weaponLostToForm} from "./transformations.mjs";
import {weaponAction, weaponActionsSetting, type WeaponActionsFor} from "./weapon-actions.mjs";
import {WILDPATH} from "../config.mjs";

type Data = Record<string, unknown>;
interface CommonActor {uuid?: string; type?: string; items?: Iterable<{id?: string | null; type?: string; name?: string; system?: {active?: boolean; definition?: {attack?: unknown} | null}}>;
  flags?: {wildpath?: {commonPolicies?: Record<string, string>}};
  effects?: Iterable<HeldEffect>; forbiddingRule?(definition: unknown): unknown}
type HoldEnding = string | {when?: string; status?: string | string[]; of?: string};
interface HeldEffect {id?: string; name?: string; disabled?: boolean; origin?: string | null; system?: {type?: string};
  flags?: {wildpath?: {conditionEffect?: {sourceRef?: string; originRef?: string | null;
  metadata?: {ridden?: boolean; control?: boolean; locked?: unknown; escapeDC?: unknown; escapeSkills?: unknown[]; escapeSkillDCs?: Record<string, number>; escapeEndsAll?: boolean; escapeByOthers?: boolean | "only"; actionDefinitionId?: string;
    escapeContest?: boolean; endsWhen?: HoldEnding | HoldEnding[];
    escapeItem?: unknown; escapeMove?: {feet?: unknown; sourceDead?: boolean}; slipHolds?: {feet?: unknown; conditions?: unknown[]};
    escapeAdds?: Record<string, {effects?: unknown; sourceDamage?: unknown} | undefined>}}}}}
const definitionOf = actionDefinitionFromAction as (item: unknown, options?: Data) => {ok: boolean; definition?: Data & {attack?: {type?: string; statistic?: string}; tags?: string[]}};
/** Its definition at its own costs, whatever its creature has readied (withReadiedCost). */
const unreadied = (item: unknown) => definitionOf(item, {readied: false}).definition;
const costOf = actionDefinitionActivationCost as (definition: Data) => Data;

const ACTION = {allOf: [{capability: "action", amount: 1}]};
const BONUS_ACTION = {allOf: [{capability: "bonus-action", amount: 1}]};
/** The shoves, a Bonus Action under Baldur's Gate 3's rule (`bonusShove`, the `bonusActionShove` world setting). */
const SHOVES = new Set(["shove", "push"]);
const SELF = {range: {type: "self"}, targeting: {type: "self"}};
const TOUCH = {range: {type: "reach", distance: {value: 5, unit: "ft"}}, targeting: {type: "single", required: true, count: 1}};
/** Baldur's Gate 3's Help on a creature at 0 Hit Points (`helpRevives`): up it gets, with 1. */
const HELP_UP = {costs: ACTION, ...TOUCH, targeting: {...TOUCH.targeting, notHostile: true, notSelf: true},
  healing: [{id: "helped-up", expression: {type: "constant", value: 1}, healingType: "healing"}], effects: []};
/** Grapple and Shove (2024): "no more than one size larger than you". */
const GRAB = {...TOUCH, targeting: {...TOUCH.targeting, maxSizeAboveSource: 1}};
const UNTIL_TURN_END = {value: 0, units: "turns", expiry: "turnEnd"};
/** An improvised weapon's 1d4, of the type that fits the object (its user picks, the GM judges). */
const IMPROVISED_DAMAGE = {
  damage: [{id: "improvised", expression: {type: "dice", number: 1, faces: 4}, damageType: "bludgeoning", provenance: "weapon-base"}],
  configuration: [{id: "damage-type", type: "damage-type", label: "WILDPATH.COMMON.ImprovisedType", required: true, defaultValue: "bludgeoning",
    allowedDamageTypes: ["bludgeoning", "piercing", "slashing", "acid", "cold", "fire", "lightning", "poison"],
    effects: [{type: "replaceDamageType", componentIds: ["improvised"], damageTypeChoiceId: "damage-type"}]}]};
/**
 * What a Dodge lasts by: "you lose these benefits if you have the Incapacitated condition or if your Speed is 0". The
 * conditions that leave a creature Incapacitated are named, as they don't give that status here.
 * shortcut: a Speed of 0 from anything else (Sentinel's Halt) keeps the Dodge; upgrade when a predicate can read a Speed.
 */
const ABLE_TO_DODGE = ["incapacitated", "stunned", "paralyzed", "petrified", "unconscious", "grappled", "restrained"]
  .map(missingCondition => ({missingCondition}));
/** Where 2024 Hide may be taken: Heavily Obscured, or no foe with a line to it at less than Three-Quarters Cover. */
const HIDDEN_PLACE = {any: [{equals: {path: "obscured", value: "heavily"}}, {not: {oneOf: {path: "coverFromFoes", values: ["none", "half"]}}}]};
const OWN_TURN = {equals: {path: "movementTurn", value: true}};
const OWN_TURN_REASON = "WILDPATH.ACTIONBAR.Reason.OwnTurn";
/** What a mount carries for as long as it is ridden: named by its rider, one for each. */
const RIDDEN = {type: "effect", slug: "ridden", img: "icons/svg/pawprint.svg", stack: "separate"};
const SLOT_LEVELS = [1, 2, 3, 4, 5, 6, 7, 8, 9];
/** Water washes a dipped weapon clean, as it puts a fire out. */
const WASHED_OFF = {when: "place", where: {equals: {path: "environment.underwater", value: true}}};
const UNTIL_NEXT_TURN = {value: 1, units: "rounds", expiry: "sourceTurnStart"};
/** An Unarmed Strike's save DC: 8 + Might modifier + Proficiency Bonus. */
const STRIKE_DC = {valueExpression: {type: "add", terms: [{type: "constant", value: 8}, {type: "ability-modifier", ability: "might"},
  {type: "proficiency-bonus"}]}};
// 2024: the target saves with Might or Agility, its choice: the one it is likelier to pass (`abilities`, the runtime).
const STRIKE_SAVE = {ability: "might", abilities: ["might", "agility"], dc: STRIKE_DC};
// 2014 (`legacyRules`): a contest instead of that save, the attacker's Athletics against the target's Athletics or
// Acrobatics, its choice. "You succeed automatically if the target is incapacitated."
const STRIKE_CONTEST = {skill: "athletics", contest: {skills: ["athletics", "acrobatics"], incapacitatedFails: true}};
// 2024 escape: a check against the escape DC of a hold (any effect with `metadata.escapeDC`: a Grappled, a custom Net); a
// success ends that hold (escapable, commonAction).
const ESCAPE = {costs: ACTION, check: {skill: "athletics", dc: {value: 10}},
  effects: [{id: "escaped", type: "condition", conditionId: "grappled", levels: -1, checkOutcomePolicy: "success"}]};
// `strike-save` tags the three for a rule on that DC alone (a Monk's Dexterity: `dc.feature`, `dc.escape`).
const strikeSave = (effect: Data) => ({...GRAB, tags: ["strike-save"], save: STRIKE_SAVE,
  effects: [{id: "on-fail", type: "condition", saveOutcomePolicy: "failure", ...effect}]});

/**
 * Help's Assisted, on an ability check: Advantage on its bearer's next check in `domain`, ending with it or at the start of
 * the helper's next turn (the 2024 Assist's skill, `check.{{skill}}`; 2014 Help, any `check`).
 */
export function assistedEffect(domain: string) {
  return {id: "assisted", type: "effect", name: "Assisted", slug: "assisted", img: "icons/svg/upgrade.svg",
    duration: {value: 1, units: "rounds", expiry: "sourceTurnStart"}, endsWhen: "checks",
    ruleElements: [{schemaVersion: 1, id: "assist-check", type: "RollMode", data: {domains: [domain], mode: "advantage"}}]};
}

/**
 * 2014 Help on an ability check (Q119 (a) default): another creature, not a foe, at any distance, has Advantage on its next
 * check of any kind, and its helper needs no proficiency.
 */
export const HELP_CHECK = Object.freeze({range: {type: "special"}, targeting: {type: "single", required: true, count: 1, notHostile: true, notSelf: true},
  effects: [assistedEffect("check")]});

/** Each common action: its lang key, icon (its own: the bar shows no name) and definition (without id and label, which `commonAction` adds). */
const COMMON: Record<string, {name: string; img: string; definition: Data}> = {
  // 2024 Dash: "extra movement for the current turn ... equal to your Speed after applying any modifiers": its Speed
  // once more for each Dash this turn (`speed.dash`; a second, with Action Surge, three times in all), after its
  // Modifiers (Exhaustion, Slow) and with its other factors (Haste and a Dash: four times).
  dash: {name: "WILDPATH.COMMON.Dash", img: "icons/svg/wingfoot.svg", definition: {costs: ACTION, ...SELF,
    effects: [{id: "dashing", type: "effect", name: "Dashing", slug: "dashing", img: "icons/svg/wingfoot.svg", duration: UNTIL_TURN_END,
      stack: "separate",
      ruleElements: [{schemaVersion: 1, id: "dash", type: "Modifier", data: {domains: ["speed.dash"], modifierType: "untyped", value: 1}}]}]}},
  disengage: {name: "WILDPATH.COMMON.Disengage", img: "icons/svg/walk.svg", definition: {costs: ACTION, ...SELF,
    effects: [{id: "disengaged", type: "effect", name: "Disengaged", slug: "disengaged", img: "icons/svg/walk.svg",
      duration: UNTIL_TURN_END, ruleElements: []}]}},
  // 2024 Dodge: Disadvantage on an attack against you "if you can see the attacker"; with no sight known, it counts as seen.
  dodge: {name: "WILDPATH.COMMON.Dodge", img: "icons/svg/shield.svg", definition: {costs: ACTION, ...SELF,
    effects: [{id: "dodging", type: "effect", name: "Dodging", slug: "dodging", img: "icons/svg/shield.svg", duration: UNTIL_NEXT_TURN,
      ruleElements: [
        {schemaVersion: 1, id: "dodge-attacked", type: "RollMode",
          predicate: {all: [...ABLE_TO_DODGE, {not: {equals: {path: "attack.seenByTarget", value: false}}}]}, data: {domains: ["attacked"], mode: "disadvantage"}},
        {schemaVersion: 1, id: "dodge-agility", type: "RollMode", predicate: {all: ABLE_TO_DODGE}, data: {domains: ["save.agility"], mode: "advantage"}}]}]}},
  // 2024 Ready: on its own turn, an Action kept for later. Until the start of its next turn, while the turn is another's,
  // each of its Actions costs its Reaction instead (withReadiedCost, action-definitions.mjs), and using one ends Readied.
  // Its response may be a move instead (readymove).
  ready: {name: "WILDPATH.COMMON.Ready", img: "icons/svg/clockwork.svg", definition: {costs: ACTION, ...SELF, requires: OWN_TURN,
    metadata: {requiresReason: OWN_TURN_REASON},
    effects: [{id: "readied", type: "effect", name: "WILDPATH.COMMON.Readied", slug: "readied", img: "icons/svg/clockwork.svg",
      duration: UNTIL_NEXT_TURN, endsWhen: {when: "acts", actions: {tagsAll: ["readied", "cost:reaction"]}}, ruleElements: []}]}},
  // 2024 Ready a spell: "you cast it as normal (expending any resources used to cast it) but hold its energy", with
  // Concentration, until its creature's next turn starts. Its Readied holds the spell and the slot's level (`storedCast`), and
  // answers with that spell alone, free at that level (readiedCast); losing Concentration loses it, slot and all.
  // Offered only to a creature with a spell to hold (commonAction).
  // shortcut: paid with a spell slot (or a cantrip), not with a feature's free cast; such a spell is readied with Ready, and
  // paid as it is cast. Upgrade when a choice can offer the chosen spell's own ways to pay.
  readyspell: {name: "WILDPATH.COMMON.ReadySpell", img: "icons/svg/aura.svg", definition: {costs: ACTION, ...SELF, requires: OWN_TURN,
    metadata: {requiresReason: OWN_TURN_REASON},
    configuration: [
      {id: "readied-spell", type: "select-one", label: "WILDPATH.COMMON.ReadySpellChoice", required: true, options: [], effects: [{type: "bindChoice"}],
        optionsFrom: {type: "spells", slotChoice: "readied-slot", actions: {tagsAll: ["cost:action"]}}},
      {id: "readied-slot", type: "resource", label: "WILDPATH.COMMON.ReadySpellSlot", required: true, effects: [{type: "bindChoice"}],
        cost: {anyOf: [[], ...SLOT_LEVELS.map(level => [{capability: `spell-slot.${level}`, amount: 1}])]},
        levelByResourceId: Object.fromEntries(SLOT_LEVELS.map(level => [`spell-slot.${level}`, level])), metadata: {freeCastLevel: 0}}],
    effects: [{id: "readied", type: "effect", name: "WILDPATH.COMMON.ReadiedSpell", slug: "readied", img: "icons/svg/aura.svg",
      concentration: true, storedCast: {action: "{{readied-spell}}", level: "{{readied-slot}}"},
      duration: UNTIL_NEXT_TURN, endsWhen: {when: "acts", actions: {tagsAll: ["readied", "cost:reaction"]}}, ruleElements: []}]}},
  // 2024 Ready: "you choose to move up to your Speed in response". Its Speed once, spent by dragging the Token (`movement.free`),
  // for the Reaction (withReadiedCost). Offered only while Readied on another creature's turn (commonAction).
  readymove: {name: "WILDPATH.COMMON.ReadyMove", img: "icons/svg/leg.svg", definition: {costs: ACTION, ...SELF,
    effects: [{id: "readied-move", type: "effect", name: "WILDPATH.COMMON.ReadyMove", slug: "readied-move", img: "icons/svg/leg.svg",
      duration: {value: 1, units: "rounds", expiry: "turnStart"}, endsWhen: "moves",
      ruleElements: [{schemaVersion: 1, id: "free-move", type: "Modifier", data: {domains: ["movement.free"], modifierType: "untyped",
        valueExpression: {type: "context", path: "actorSystem.resources.movement.max"}}}]}]}},
  // 2024 Help, assisting an attack: "the first attack roll that the ally makes against the enemy" beside you has
  // Advantage, until the start of your next turn: only an ally of the helper's (`attack.helpedByAlly`), and its attack
  // ends it (`attackedByAllyOfSource`).
  help: {name: "WILDPATH.COMMON.Help", img: "icons/svg/upgrade.svg", definition: {costs: ACTION, ...TOUCH,
    effects: [{id: "helped", type: "effect", name: "Distracted", slug: "distracted", img: "icons/svg/upgrade.svg",
      duration: UNTIL_NEXT_TURN, endsWhen: "attackedByAllyOfSource",
      ruleElements: [{schemaVersion: 1, id: "help-attacked", type: "RollMode", predicate: {equals: {path: "attack.helpedByAlly", value: true}},
        data: {domains: ["attacked"], mode: "advantage"}}]}]}},
  // 2024 Help, assisting an ability check: an ally near enough (30 feet) has Advantage on its next check with one of the
  // helper's skills, until the start of the helper's next turn (`endsWhen: "checks"`). Its skill is chosen when used. A
  // 2014 world's is HELP_CHECK (`legacyRules`).
  assist: {name: "WILDPATH.COMMON.Assist", img: "icons/svg/light.svg", definition: {costs: ACTION,
    range: {type: "ranged", normal: {value: 30, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
    effects: [assistedEffect("check.{{skill}}")]}},
  // 2024 Help, first aid: a DC 10 Wits (Medicine) check makes a dying creature stable. Offered only while its user targets
  // one (commonAction).
  stabilize: {name: "WILDPATH.COMMON.Stabilize", img: "icons/svg/heal.svg", definition: {costs: ACTION, ...TOUCH,
    check: {ability: "wits", skill: "medicine", dc: {value: 10}}, stabilize: true}},
  // 2024 Hide: only while Heavily Obscured or behind Three-Quarters or Total Cover from every foe (Q118 (b) default; the
  // place's `obscured` and `coverFromFoes`, foundry-v14-senses.mts placeContext). A feature's own place requirement
  // replaces it (Nature's Mantle: Lightly Obscured), as the converter writes it. "Make note of your check's total, which is
  // the DC for a creature to find you with a Wisdom (Perception) check": its Invisible keeps the total (`foundDC`, Q18.2).
  // "The condition ends on you immediately after ... you make an attack roll, ... or you cast a spell with a Verbal
  // component" (endsWhen); a sound louder than a whisper stays by hand.
  hide: {name: "WILDPATH.COMMON.Hide", img: "icons/svg/cowled.svg", definition: {costs: ACTION, ...SELF, requires: HIDDEN_PLACE,
    metadata: {requiresReason: "WILDPATH.ACTIONBAR.Reason.HidingPlace"},
    check: {ability: "agility", skill: "stealth", dc: {value: 15}},
    effects: [{id: "hidden", type: "condition", conditionId: "invisible", checkOutcomePolicy: "success", metadata: {foundDC: "check",
      endsWhen: ["attacks", {when: "acts", actions: {tagsAll: ["cast", "component:verbal"]}}]}}]}},
  grapple: {name: "WILDPATH.COMMON.Grapple", img: "icons/svg/anchor.svg", definition: {costs: ACTION, ...strikeSave({conditionId: "grappled"})}},
  // 2024 Shove: on a failed save, the target is pushed 5 feet away or has the Prone condition; one action for each.
  shove: {name: "WILDPATH.COMMON.Shove", img: "icons/svg/falling.svg", definition: {costs: ACTION, ...strikeSave({conditionId: "prone"})}},
  push: {name: "WILDPATH.COMMON.Push", img: "icons/svg/thrust.svg", definition: {costs: ACTION, ...GRAB,
    tags: ["strike-save"], save: STRIKE_SAVE, push: {distance: 5}}},
  unarmed: {name: "WILDPATH.COMMON.UnarmedStrike", img: "icons/svg/combat.svg", definition: {costs: ACTION, ...TOUCH, tags: ["unarmed"],
    attack: {type: "melee", statistic: "weapon", defenseKey: "ac", proficient: true},
    damage: [{id: "unarmed", expression: {type: "constant", value: 1}, damageType: "bludgeoning", provenance: "weapon-base"}]}},
  // 2024 Improvised Weapons: an object at hand, swung, or thrown 20/60. No Proficiency Bonus (`proficient` unset). Thrown it is
  // a ranged attack by Agility, as only a weapon's Thrown property keeps Might; `melee` says it is no Ranged weapon (Archery).
  improvised: {name: "WILDPATH.COMMON.Improvised", img: "icons/svg/barrel.svg", definition: {costs: ACTION, ...TOUCH,
    attack: {type: "melee", statistic: "weapon", defenseKey: "ac", weapon: {category: "improvised"}}, ...IMPROVISED_DAMAGE}},
  improvisedthrown: {name: "WILDPATH.COMMON.ImprovisedThrown", img: "icons/svg/tankard.svg", definition: {costs: ACTION, targeting: TOUCH.targeting,
    range: {type: "ranged", normal: {value: 20, unit: "ft"}, long: {value: 60, unit: "ft"}},
    attack: {type: "ranged", statistic: "weapon", defenseKey: "ac", ability: "agility", properties: ["thrown"],
      weapon: {category: "improvised", melee: true}}, ...IMPROVISED_DAMAGE}},
  // 2024 Search, Study and Influence: the Action, then a check of one of its skills, which the GM judges (no DC). A check of
  // a skill it `finds` with also finds hidden creatures whose `foundDC` it meets (foundry-v14-search.mts).
  search: {name: "WILDPATH.COMMON.Search", img: "icons/svg/eye.svg", definition: {costs: ACTION, ...SELF,
    metadata: {test: {skills: ["perception", "insight", "medicine", "survival"], finds: ["perception"]}}}},
  study: {name: "WILDPATH.COMMON.Study", img: "icons/svg/book.svg", definition: {costs: ACTION, ...SELF,
    metadata: {test: {skills: ["arcana", "history", "investigation", "nature", "religion"], findsAreas: ["investigation"]}}}},
  influence: {name: "WILDPATH.COMMON.Influence", img: "icons/svg/sound.svg", definition: {costs: ACTION, ...SELF,
    metadata: {test: {skills: ["deception", "intimidation", "performance", "persuasion", "animal-handling"]}}}},
  // The creature's own escape (Athletics or Acrobatics). Offered only while it has a hold with an escape DC (commonAction).
  escape: {name: "WILDPATH.COMMON.Escape", img: "icons/svg/net.svg", definition: {...ESCAPE, ...SELF}},
  // A hold whose text lets another creature free its creature (`escapeByOthers`): the same check, by one within reach.
  // shortcut: 5 ft, not a longer reach; upgrade when range reads the creature's reach.
  free: {name: "WILDPATH.COMMON.Free", img: "icons/svg/padlock.svg", definition: {...ESCAPE, ...TOUCH}},
  // A hold left by spending movement instead (`metadata.escapeMove`: a dead swallower's corpse); its cost is the hold's feet.
  slip: {name: "WILDPATH.COMMON.Slip", img: "icons/svg/door-exit.svg", definition: {costs: {allOf: []}, ...SELF}},
  // Standing up from Prone: half its Speed, spent as movement (commonAction). Offered only while Prone, and not on
  // another's turn: the movement left then is last turn's, so standing up would cost nothing.
  stand: {name: "WILDPATH.COMMON.Stand", img: "icons/svg/up.svg", definition: {costs: {allOf: []}, ...SELF,
    requires: OWN_TURN, metadata: {requiresReason: OWN_TURN_REASON}}},
  // A long jump to where its player clicks (applications/jump.mts): only a move, so it costs what the move does. Baldur's Gate
  // 3's (`bonusJump`) costs a Bonus Action and goes its own distance without a run-up, for at most 10 feet (`jump.leap`).
  jump: {name: "WILDPATH.COMMON.Jump", img: "icons/svg/jump.svg", definition: {costs: {allOf: []}, ...SELF,
    requires: OWN_TURN, metadata: {requiresReason: OWN_TURN_REASON, jump: {}}}},
  // Baldur's Gate 3's Dip (`dipWeapons`): a weapon held in fire or poison near its creature adds that damage for some turns.
  // What there is to dip it in is `dips` (foundry-v14-dip.mts), what it adds WILDPATH.DIPS.
  // shortcut: one weapon at a time, as a new dip replaces the last; upgrade when an effect's slug can name the weapon chosen.
  dip: {name: "WILDPATH.COMMON.Dip", img: "icons/svg/acid.svg", definition: {costs: BONUS_ACTION, ...SELF,
    configuration: [{id: "weapon", type: "select-one", label: "WILDPATH.COMMON.DipWeapon", required: true, options: [], optionsFrom: {type: "weapons"},
      effects: [{type: "bindChoice"}]}]}},
  // 2024 Mounted Combat: up on a willing creature a size larger, or off it, for half its Speed on its own turn; what follows is
  // foundry-v14-mounts' (`mount`). A controlled mount acts on its rider's turn too, and takes only three Actions.
  mount: {name: "WILDPATH.COMMON.Mount", img: "icons/svg/pawprint.svg", definition: {costs: {allOf: []}, range: TOUCH.range,
    targeting: {type: "single", required: true, count: 1, notHostile: true, notSelf: true, minSizeAboveSource: 1},
    requires: OWN_TURN, metadata: {requiresReason: OWN_TURN_REASON}, mount: "on",
    configuration: [{id: "rides", type: "select-one", label: "WILDPATH.COMMON.MountRides", required: true, defaultValue: "controlled",
      effects: [{type: "keep-effect", effectIds: ["controlled", "independent"]}],
      options: [{id: "controlled", value: "controlled", label: "WILDPATH.COMMON.MountControlled"},
        {id: "independent", value: "independent", label: "WILDPATH.COMMON.MountIndependent"}]}],
    effects: [
      {id: "controlled", ...RIDDEN, name: "WILDPATH.COMMON.RiddenControlled", metadata: {ridden: true, control: true, controllerTurn: true},
        ruleElements: [{schemaVersion: 1, id: "controlled-mount", type: "Forbid", data: {reason: "WILDPATH.REFUSAL.ControlledMount",
          actions: {all: [{tagsAny: ["cost:action", "attack"]},
            {notTagsAny: ["id:common:dash", "id:common:disengage", "id:common:dodge", "cost:reaction"]}]}}}]},
      {id: "independent", ...RIDDEN, name: "WILDPATH.COMMON.Ridden", metadata: {ridden: true}, ruleElements: []}]}},
  dismount: {name: "WILDPATH.COMMON.Dismount", img: "icons/svg/down.svg", definition: {costs: {allOf: []}, ...SELF,
    requires: OWN_TURN, metadata: {requiresReason: OWN_TURN_REASON}, mount: "off"}},
  // 2024 Burning: "you can take an action to extinguish the fire by giving yourself the Prone condition". Offered only while its
  // creature has a condition that can be put out (`putOut`, config.mjs); it ends every instance.
  extinguish: {name: "WILDPATH.COMMON.Extinguish", img: "icons/svg/fire.svg", definition: {costs: ACTION, ...SELF,
    effects: [{id: "prone", type: "condition", conditionId: "prone"}]}},
  // Disarming a trap it has found: a lasting area beside it with a `disarmDC`, which a check that meets it ends
  // (foundry-v14-search.mts). Offered only then (`disarms`).
  disarm: {name: "WILDPATH.COMMON.Disarm", img: "icons/svg/trap.svg", definition: {costs: ACTION, ...SELF,
    metadata: {test: {skills: ["sleight-of-hand"], disarms: true}}}},
  // A lock beside it (foundry-v14-locks, `lock`): picked with thieves' tools, forced, or opened with its key. Each is
  // offered only while that way is open, against the lock's own DC (commonAction).
  picklock: {name: "WILDPATH.COMMON.PickLock", img: "icons/svg/door-locked-outline.svg", definition: {costs: ACTION, ...SELF, check: {ability: "agility", tool: "thief"}}},
  forcelock: {name: "WILDPATH.COMMON.ForceLock", img: "icons/svg/door-steel.svg", definition: {costs: ACTION, ...SELF, check: {ability: "might", skill: "athletics"}}},
  openlock: {name: "WILDPATH.COMMON.OpenLock", img: "icons/svg/door-open-outline.svg", definition: {costs: {allOf: []}, ...SELF}},
  // 2024 Utilize: using an object that takes an action (a lever); the card says it was used.
  utilize: {name: "WILDPATH.COMMON.Utilize", img: "icons/svg/lever.svg", definition: {costs: ACTION, ...SELF}}
};

export const COMMON_ACTION_IDS = Object.freeze([...Object.keys(COMMON), "opportunity"]);

/**
 * The creature's Opportunity Attack: its first melee attack Action made with a weapon, not a spell attack (2024: "one melee
 * attack with a weapon or an Unarmed Strike"; a spell needs War Caster), else its Unarmed Strike, costing its Reaction.
 * The weapon's own definition id is kept, so the weapon's own modifiers still count. `meets` passes over an Action whose
 * own `requires` does not hold (a Martial Arts strike while armored), so the next melee Action is taken; so is one its
 * creature's rules forbid as this attack (a Greatsword while it wields a Shield). Null for a
 * creature with nothing to strike with: one, no character, whose melee attacks are all spell attacks, not all of them
 * spells it casts (a Spiritual Weapon).
 */
function opportunityDefinition(actor: CommonActor, meets: (definition: Data) => boolean = () => true) {
  // Tagged as one (Sentinel's Halt answers its hits).
  const asOpportunity = (definition: Data) => ({...definition, costs: {allOf: [{capability: "reaction", amount: 1}]},
    tags: [...new Set([...((definition as {tags?: string[]}).tags ?? []), "opportunity"])]});
  let armed = false;
  let strikes = false;
  // Asked of every creature at every step of a move: each Item is worked out once, up to the weapon used, and one written
  // without an attack never.
  for ( const item of actor.items ?? [] ) {
    if ( (item.type !== "action") || (item.system?.active === false) || (item.system?.definition && !item.system.definition.attack) || weaponLostToForm(item, actor) ) continue;
    const definition = unreadied(item);
    if ( definition?.attack?.type !== "melee" ) continue;
    if ( (definition.attack.statistic ?? "weapon") !== "weapon" ) { strikes ||= !definition.tags?.includes("spell"); continue; }
    armed = true;
    const attack = asOpportunity(definition);
    if ( meets(definition) && !actor.forbiddingRule?.(attack) ) return {weapon: shownName(item), weaponItem: item.id, definition: attack};
  }
  if ( !armed && (actor.type !== "character") && strikes ) return null;
  return {weapon: null, weaponItem: null, definition: asOpportunity({schemaVersion: 1, id: "common:unarmed", ...structuredClone(COMMON.unarmed!.definition)})};
}

/** Which use gave a condition effect: the same Action's effects from the same source share it (a repeated save, an escape). */
export function effectGroupKey(effect: {id?: string; flags?: {wildpath?: {conditionEffect?: {sourceRef?: unknown; metadata?: {actionDefinitionId?: unknown}}}}}) {
  const flag = effect.flags?.wildpath?.conditionEffect;
  return `${String(flag?.metadata?.actionDefinitionId ?? effect.id)}|${String(flag?.sourceRef ?? "")}`;
}

/**
 * The ids of the other effects among `effects` that end with the hold `held` (its group, effectGroupKey), when it has
 * `metadata.escapeEndsAll`; else none. Escape and Free use it, and a hold's body destroyed (foundry-v14-holders).
 */
export function endsWithHold<E extends Parameters<typeof effectGroupKey>[0] & {flags?: {wildpath?: {conditionEffect?: {
  metadata?: {escapeEndsAll?: boolean}}}}}>(effects: Iterable<E>, held: E): string[] {
  if ( held.flags?.wildpath?.conditionEffect?.metadata?.escapeEndsAll !== true ) return [];
  return [...effects].filter(effect => (effect !== held) && effect.id && (effectGroupKey(effect) === effectGroupKey(held)))
    .map(effect => effect.id!);
}

/**
 * What the creature can escape: each enabled effect with a finite escape DC (`metadata.escapeDC`) is a hold, a
 * condition (a Grappled, a Restrained, a Blinded) or a custom effect (a hold of its own, without a status). Of one
 * kind (a condition, else the effect itself) only the instance with the highest DC is escaped (one instance per source,
 * Q19 (a)), the higher DC first (a Grappled first among equals). Each has the skills it may roll (`metadata.escapeSkills`, Web's Athletics
 * only; an ability id is a plain ability check; else Athletics or Acrobatics; one with a DC of its own in `metadata.escapeSkillDCs`,
 * a Chain burst by Athletics DC 20, rolls against that), and with `metadata.escapeEndsAll` ("On a success, the spell ends": Ensnaring
 * Strike) the ids of the other effects the same Action gave it from the same source (effectGroupKey, as
 * repeatSaveGroups), which a success ends too; a custom hold, which no removal row can name, puts its own id first. With
 * `byOthers`, only a hold another creature may free it from (`metadata.escapeByOthers`: a Net's "the target or a
 * creature within 5 feet"; `"only"`, another alone: a sleeper shaken awake). `escapeDC: "none"` is a hold left for the
 * Action alone, no check (`dc` null). A hold `attempter` is barred from (a Forbid on `escape:<the hold's Action id>`: a lockout
 * after a failed try) is left out, unless the Action itself is barred, which the bar then shows as forbidden. A hold of a
 * 2014 Grapple (`metadata.escapeContest`) names its `grappler`, whose check a 2014 escape contests instead of the DC.
 */
function escapable(actor: CommonActor, {byOthers=false, attempter=actor, query={} as Data}={}) {
  const effects = [...(actor.effects ?? [])].filter(effect => !effect.disabled);
  const forbids = (tags: string[]) => Boolean(attempter.forbiddingRule?.({...query, tags}));
  let whole: boolean | undefined;  // asked only once a hold is found: the bar builds Escape and Free on every render
  const barred = (actionId: unknown) => Boolean(actionId) && !(whole ??= forbids([])) && forbids([`escape:${String(actionId)}`]);
  return effects.map(effect => ({effect, metadata: effect.flags?.wildpath?.conditionEffect?.metadata ?? {},
    conditionId: effect.system?.type ?? "",
    noCheck: effect.flags?.wildpath?.conditionEffect?.metadata?.escapeDC === "none",
    dc: (effect.flags?.wildpath?.conditionEffect?.metadata?.escapeDC === "none") ? 0 : effect.flags?.wildpath?.conditionEffect?.metadata?.escapeDC}))
    // A number only: a hand-written null or "" (Number() makes 0) is no hold.
    .filter((entry): entry is typeof entry & {dc: number} => (typeof entry.dc === "number") && Number.isFinite(entry.dc))
    .filter(entry => byOthers ? [true, "only"].includes(entry.metadata.escapeByOthers ?? false) : (entry.metadata.escapeByOthers !== "only"))
    .filter(entry => !barred(entry.metadata.actionDefinitionId))
    // One that lasts only while another is held (Smother's Restrained "until the grapple ends") is no hold of its own.
    .filter((held, _index, all) => ![held.metadata.endsWhen ?? []].flat().some(ending => (typeof ending === "object") && (ending.when === "statusEnds")
      && (ending.of !== "source") && all.some(other => (other !== held) && other.conditionId && [ending.status].flat().includes(other.conditionId))))
    .sort((a, b) => (b.dc - a.dc) || (((a.conditionId === "grappled") ? 0 : 1) - ((b.conditionId === "grappled") ? 0 : 1)))
    // Of one kind's holds only the highest DC's is escaped (Q19 (a)); the choice is across kinds (Q93 (a)).
    .filter((held, index, all) => all.findIndex(other => (other.conditionId || other.effect) === (held.conditionId || held.effect)) === index)
    .map(held => {
      const skills = (held.metadata.escapeSkills ?? []).filter(skill => typeof skill === "string");
      const group = endsWithHold(effects, held.effect);
      return {effectId: held.effect.id ?? null, conditionId: held.conditionId, name: held.effect.name ?? "", dc: held.dc, noCheck: held.noCheck,
        skills: skills.length ? skills : ["athletics", "acrobatics"],
        skillDCs: (held.metadata.escapeSkillDCs ?? {}) as Record<string, number>, actionId: held.metadata.actionDefinitionId ?? null,
        endsEffects: (!held.conditionId && held.effect.id) ? [held.effect.id, ...group] : group, adds: held.metadata.escapeAdds ?? {},
        // A 2014 Grapple's: its grappler contests the escape, while it is there to.
        grappler: (held.metadata.escapeContest === true) ? holdGiver(held.effect)?.uuid ?? null : null,
        // `escapeItem: "destroy"` (Iron Bands): the Item that gave it (its origin, the giving Action) is destroyed on a success.
        item: (held.metadata.escapeItem === "destroy")
          ? {outcome: "destroy", origin: held.effect.flags?.wildpath?.conditionEffect?.originRef ?? held.effect.origin ?? null} : null};
    });
}

/**
 * The hold the creature can leave by spending movement (`metadata.escapeMove: {feet, sourceDead?}`), the cheapest first, or
 * null: an enabled effect whose `feet` is a positive number and, with `sourceDead`, whose giver (its `sourceRef`) is dead
 * or gone ("If the toad dies, ... can escape from the corpse using 5 feet of movement"); or a condition its creature's own
 * `metadata.slipHolds: {feet, conditions}` names (Wormlike Movement's Grappled and Restrained). The ids it ends: its own, then
 * its `escapeEndsAll` group (endsWithHold).
 */
function slippable(actor: CommonActor) {
  const effects = [...(actor.effects ?? [])].filter(effect => !effect.disabled);
  const deadGiver = (effect: HeldEffect) => {
    const source = holdGiver(effect);
    return !source || [...(source.effects ?? [])].some(each => !each.disabled && (each.system?.type === "dead"));
  };
  const feetOf = (move: {feet?: unknown} | undefined) => (((typeof move?.feet === "number") && (move.feet > 0)) ? move.feet : null);
  // The creature's own power to slip a condition (`metadata.slipHolds: {feet, conditions}` on an effect it has: Revelation
  // in Flesh's "spend 5 feet of movement to escape from nonmagical restraints or being Grappled").
  // shortcut: any such condition, magical or not; upgrade when a hold records whether its source was magical.
  const powers = effects.map(effect => effect.flags?.wildpath?.conditionEffect?.metadata?.slipHolds)
    .filter(power => feetOf(power) && Array.isArray(power!.conditions));
  const held = effects.flatMap(effect => {
    const move = effect.flags?.wildpath?.conditionEffect?.metadata?.escapeMove;
    const own = (feetOf(move) && ((move!.sourceDead !== true) || deadGiver(effect))) ? [feetOf(move)!] : [];
    const granted = powers.filter(power => effect.system?.type && power!.conditions!.includes(effect.system.type)).map(power => feetOf(power)!);
    return effect.id ? [...own, ...granted].map(feet => ({effect, feet})) : [];
  }).sort((a, b) => a.feet - b.feet)[0];
  if ( !held ) return null;
  return {feet: held.feet, endsEffects: [held.effect.id!, ...endsWithHold(effects, held.effect)],
    adds: held.effect.flags?.wildpath?.conditionEffect?.metadata?.escapeAdds?.slip};
}

/**
 * Half a creature's Speed, rounded down, at most the feet its rules cap `cost` at (`ResourceCap` on `standing` or `mounting`);
 * null while its Speed is 0.
 */
function halfSpeed(actor: CommonActor & {system?: {walkingSpeed?: number; resourceCaps?: Record<string, number>}}, cost: "standing" | "mounting") {
  const speed = Number(actor.system?.walkingSpeed) || 0;
  return (speed > 0) ? Math.floor(Math.min(speed / 2, actor.system?.resourceCaps?.[cost] ?? Infinity)) : null;
}

const movementCosts = (feet: number) => ({allOf: feet ? [{capability: "movement", amount: feet}] : []});

/**
 * What standing up takes of a Prone creature: half its Speed (halfSpeed; `system.walkingSpeed`, no Dash's extra), ending
 * every source's Prone. Null while its Speed is 0, or while one is locked (Hideous Laughter's: it can't end that itself).
 */
function standing(actor: CommonActor) {
  const prone = [...(actor.effects ?? [])].filter(effect => !effect.disabled && effect.id && (effect.system?.type === "prone"));
  const feet = halfSpeed(actor, "standing");
  if ( !prone.length || (feet === null) || prone.some(effect => effect.flags?.wildpath?.conditionEffect?.metadata?.locked === true) ) return null;
  return {feet, endsEffects: prone.map(effect => effect.id!), adds: undefined};
}

/** The effects putting out a creature's fire ends: every enabled condition whose definition can be put out (`putOut`). */
const burningOn = (actor: CommonActor) => [...(actor.effects ?? [])].filter(effect => !effect.disabled && effect.id
  && (WILDPATH as {CONDITIONS?: Record<string, {putOut?: boolean} | undefined>}).CONDITIONS?.[effect.system?.type ?? ""]?.putOut);

/** Whether it lies at 0 Hit Points alive, stable or not: whom Help gets up (`helpRevives`). */
const isDowned = (actor: CommonActor | null) => {
  const {statuses, system} = (actor ?? {}) as {statuses?: Iterable<string>; system?: {resources?: {health?: {value?: number}}}};
  return (system?.resources?.health?.value === 0) && !new Set(statuses ?? []).has("dead");
};

/** What Help ends on a creature it gets up: its Prone, what can be put out, and each hold another may free it from. */
const helpedOutOf = (helper: CommonActor, other: CommonActor, query: Data) => [
  ...[...(other.effects ?? [])].filter(effect => !effect.disabled && effect.id && (effect.system?.type === "prone")), ...burningOn(other)]
  .map(effect => effect.id!).concat(escapable(other, {byOthers: true, attempter: helper, query})
    .flatMap(({effectId, endsEffects}) => [...(effectId ? [effectId] : []), ...endsEffects]));

/** The Actor that gave a hold (its `sourceRef`), or null once it is gone. */
function holdGiver(effect: HeldEffect) {
  const ref = effect.flags?.wildpath?.conditionEffect?.sourceRef;
  const giver = (ref ? sourceRefDocument(ref) : null) as {actor?: unknown} | null;
  return (giver?.actor ?? giver) as {uuid?: string; effects?: Iterable<HeldEffect>} | null;
}

/** An Action ref naming a common action, `common:<id>`, or a weapon's (`common:weapon:<row>:<Item id>`); its id, or null. */
export function commonActionId(ref: unknown): string | null {
  const weapon = /^common:(weapon:[\w-]+:[\w-]+)$/.exec(String(ref ?? ""));
  if ( weapon ) return weapon[1]!;
  const match = /^common:([a-z]+)$/.exec(String(ref ?? ""));
  return match && COMMON_ACTION_IDS.includes(match[1]!) ? match[1]! : null;
}

/** The world's rules from Baldur's Gate 3 that change common actions, each a setting that is off by default: commonAction's options. */
export function commonActionRules(settings: {get(scope: string, key: string): unknown} | null | undefined) {
  const on = (key: string) => { try { return settings?.get("wildpath", key) === true; } catch (_error) { return false; } };
  return {bonusShove: on("bonusActionShove"), helpRevives: on("helpRevives"), bonusJump: on("bonusActionJump"), dipWeapons: on("dipWeapons"),
    weaponActions: weaponActionsSetting(settings)};
}

/** What a creature sent off at once does (a `Compel` with `reaction`): Ready's move, up to its Speed, for its Reaction. */
export const reactionMove = (label: string) => ({id: "common-readymove", type: "action", name: label, system: {definition: {schemaVersion: 1, id: "common:readymove", label,
  ...COMMON.readymove!.definition, effects: (COMMON.readymove!.definition.effects as Data[]).map(effect => ({...structuredClone(effect), name: label})),
  costs: {allOf: [{capability: "reaction", amount: 1}]}} as Data}});

/**
 * The common action `id` as an Action Item of `actor`, built fresh: `{id, uuid: "common:<id>", type: "action",
 * name, img, system: {definition}, actor}`. `localize` turns its lang key into its name. Its reaction setting
 * (Always, Ask, Never) is the creature's own, `flags.wildpath.commonPolicies.<id>`. With `bonusShove`, Shove costs a
 * Bonus Action, and with `helpRevives`, Help gets a `target` at 0 Hit Points up, and with `bonusJump`, Jump is Baldur's Gate 3's; Dip needs `dipWeapons` and something to dip in (`dips`), a weapon's (`weapon:<row>:<Item id>`, weapon-actions.mts) `weaponActions`; with `legacyRules` (a world on the 2014 rules), Assist is 2014 Help, and
 * Grapple, Shove and escaping a Grapple are contests. Free needs `target`, the held creature it would free (its first target), and Stabilize a dying one; Disarm needs a trap in reach (`disarms`), the three lock Actions a lock in reach they can open (`lock`: lockBeside),
 * Mount a creature it may ride (`mountable`; one its user doesn't own, `ownsTarget`, is asked) and Dismount that it rides one (`riding`). The
 * Opportunity Attack takes only a melee Action `meets` allows (the reaction provider's `requires` check).
 */
export function commonAction(actor: unknown, id: string, {localize=(key: string) => key, bonusShove=false, helpRevives=false, bonusJump=false, dipWeapons=false, dips=[], weaponActions="off", legacyRules=false, target=null, disarms=false, lock=null, mountable=false, ownsTarget=false, riding=false, meets}: {
  localize?: (key: string) => string; bonusShove?: boolean; helpRevives?: boolean; bonusJump?: boolean; dipWeapons?: boolean; dips?: readonly string[]; weaponActions?: WeaponActionsFor; legacyRules?: boolean; target?: unknown; disarms?: boolean; lock?: {pickDC: number | null; forceDC: number | null; opens: boolean} | null; mountable?: boolean; ownsTarget?: boolean; riding?: boolean; meets?: (definition: Data) => boolean}={}) {
  if ( id.startsWith("weapon:") ) return weaponAction(actor, id, {localize, whose: weaponActions});
  const creature = (actor ?? {}) as CommonActor;
  const flags = {wildpath: {reactionPolicy: creature.flags?.wildpath?.commonPolicies?.[id]}};
  if ( id === "opportunity" ) {
    const attack = opportunityDefinition(creature, meets);
    if ( !attack ) return null;
    const {weapon, weaponItem, definition} = attack;
    const name = `${localize("WILDPATH.COMMON.OpportunityAttack")}${weapon ? ` (${weapon})` : ""}`;
    return {id: "common-opportunity", uuid: "common:opportunity", type: "action", name, img: "icons/svg/sword.svg", flags,
      // The weapon it strikes with, so that weapon's own rules count (weaponUsed), as on a weapon action.
      ...(weaponItem ? {weaponItem} : {}),
      activationCost: costOf(definition), system: {active: true, definition: {...definition, label: name}}, actor};
  }
  const entry = COMMON[id];
  if ( !entry ) return null;
  // Free: another creature's hold that allows it (`target`, the creature it would free; never itself, which Escapes).
  const other = target as CommonActor | null;
  // The attempter (itself for Escape, the helper for Free) asks its Forbids about this Action and each hold.
  const query = {...entry.definition, id: `common:${id}`};
  const holds = (id === "escape") ? escapable(creature, {query})
    : ((id === "free") && other && (other.uuid !== creature.uuid)) ? escapable(other, {byOthers: true, attempter: creature, query}) : [];
  if ( ["escape", "free"].includes(id) && !holds.length ) return null;
  if ( (id === "stabilize") && ((other?.uuid === creature.uuid) || !isDying(other as Parameters<typeof isDying>[0])) ) return null;
  if ( (id === "readymove") && (!readiedFor(creature, query) || movementTurn(creature)) ) return null;
  if ( (id === "disarm") && !disarms ) return null;
  const lockDC = (id === "picklock") ? lock?.pickDC : ((id === "forcelock") ? lock?.forceDC : null);
  if ( (["picklock", "forcelock"].includes(id) && (lockDC == null)) || ((id === "openlock") && !lock?.opens) ) return null;
  const crossing = ["mount", "dismount"].includes(id) ? halfSpeed(creature, "mounting") : null;
  if ( (["mount", "dismount"].includes(id) && (crossing === null)) || ((id === "mount") && (riding || !mountable || (other?.type === "vehicle"))) || ((id === "dismount") && !riding) ) return null;
  // Both end what they name for feet of movement.
  const slipped = (id === "slip") ? slippable(creature) : ((id === "stand") ? standing(creature) : null);
  if ( ["slip", "stand"].includes(id) && !slipped ) return null;
  if ( (id === "dip") && !(dipWeapons && dips.length) ) return null;
  // A rider goes where its mount goes: the authority refuses its own move.
  if ( (id === "jump") && (riding || !canJump(creature as Parameters<typeof canJump>[0])) ) return null;
  const burning = (id === "extinguish") ? burningOn(creature) : null;
  if ( burning && !burning.length ) return null;
  // Assist: one of its skill proficiencies, chosen when used; none, no Assist (2014 Help asks for neither).
  const choosesSkill = (id === "assist") && !legacyRules;
  const skills = choosesSkill ? Object.entries((creature as {system?: {skills?: Record<string, {proficiency?: number}>}}).system?.skills ?? {})
    .filter(([key]) => (skillProficiency as (actor: unknown, skill: string) => number)(creature, key) >= 1).map(([key]) => key) : [];
  if ( choosesSkill && !skills.length ) return null;
  const helpsUp = helpRevives && (id === "help") && other && (other.uuid !== creature.uuid) && isDowned(other);
  const name = localize(entry.name);
  const definition: Data = {schemaVersion: 1, id: `common:${id}`, label: name, ...structuredClone(helpsUp ? HELP_UP : entry.definition),
    ...(((id === "assist") && legacyRules) ? structuredClone(HELP_CHECK) : {}),
    ...((bonusShove && SHOVES.has(id)) ? {costs: structuredClone(BONUS_ACTION)} : {})};
  if ( legacyRules && (entry.definition.save === STRIKE_SAVE) ) {
    delete definition.save;
    definition.check = structuredClone(STRIKE_CONTEST);
    for ( const effect of (definition.effects ?? []) as Data[] ) delete effect.saveOutcomePolicy;
  }
  if ( lockDC != null ) definition.check = {...(definition.check as Data), dc: {value: lockDC}};
  if ( crossing !== null ) definition.costs = movementCosts(crossing);
  if ( id === "mount" ) {
    // A character carries its rider as it likes, and one that another rider controls takes only a passenger.
    const led = [...(other?.effects ?? [])].some(effect => {
      const {ridden, control} = effect.flags?.wildpath?.conditionEffect?.metadata ?? {};
      return ridden && control && !effect.disabled;
    });
    if ( led || (other?.type === "character") ) {
      delete definition.configuration;
      definition.effects = (definition.effects as Data[]).filter(effect => effect.id === "independent");
    }
    // "A willing creature": its controller says so, as a controlled mount is lent to its rider's player.
    if ( !ownsTarget || (other?.type === "character") ) definition.targeting = {...(definition.targeting as Data), willingUnless: {any: []}};
  }
  for ( const effect of (definition.effects ?? []) as Data[] ) if ( effect.name ) effect.name = localize(String(effect.name));
  // What it applies came from its creature, as an Item's Action names its Actor: a Grapple's Grappled names its grappler.
  if ( creature.uuid ) definition.source = {type: "actor", ref: `uuid:${creature.uuid}`, uuid: creature.uuid};
  if ( holds.length ) {
    // Whichever of its skills is better for it (2024 lets it choose Athletics or Acrobatics), against that escape DC: one
    // whose total floor reaches the DC can't fail (Indomitable Might's Athletics), else the larger bonus over its DC.
    const abilityOnly = (id: string) => Object.hasOwn((WILDPATH as {ABILITIES: object}).ABILITIES, id);
    // No check to take: what it ends stands in the definition's metadata, as Slip's does.
    const uncheckedMetadata = (held: (typeof holds)[number]) => ({endsEffects: held.endsEffects, ...(held.item ? {escapeItem: held.item} : {})});
    const dcOf = (held: (typeof holds)[number], skill: string) => held.skillDCs[skill] ?? held.dc;
    const bestSkill = (held: (typeof holds)[number]) => {
      const margin = (skill: string) => {
        const statistic = (resolveActorCheckStatistic as (actor: unknown, options: Data) => {totalModifier?: number; totalMinimum?: number} | null)(
          creature, abilityOnly(skill) ? {ability: skill} : {skill});
        return (Number(statistic?.totalMinimum) >= dcOf(held, skill)) ? Infinity : (statistic?.totalModifier ?? -Infinity) - dcOf(held, skill);
      };
      return held.skills.reduce((best, skill) => (margin(skill) > margin(best) ? skill : best));
    };
    const escapeFrom = (held: (typeof holds)[number]) => {
      if ( held.noCheck ) return null;
      // What it escapes, a condition (Powerful Build reads `grappled`), else null (a custom hold).
      const best = bestSkill(held);
      const contested = legacyRules && held.grappler;
      return {...(abilityOnly(best) ? {ability: best} : {skill: best}),
        ...(contested ? {skills: held.skills, contest: {skills: ["athletics"], by: held.grappler}} : {dc: {value: dcOf(held, best)}}),
        escapes: held.conditionId || null, ...(held.endsEffects.length ? {endsEffects: held.endsEffects} : {}),
        ...(held.item ? {escapeItem: held.item} : {})};
    };
    // A success ends a condition hold alone, named by its effect id: another source's keeps holding it (Q19 (a)). A custom
    // hold has no row: its own id in `check.endsEffects` ends it.
    const removal = (held: (typeof holds)[number], id: string) => (held.conditionId ? [{...(definition.effects as Data[])[0]!, id,
      ...(held.noCheck ? {checkOutcomePolicy: "any"} : {}), conditionId: held.conditionId, ...(held.effectId ? {metadata: {effectId: held.effectId}} : {})}] : []);
    // What an attempt at a hold adds (`metadata.escapeAdds.<escape | free>`): effect rows (a failed try's lockout on its
    // `appliesTo: "source"`) and damage to the attempter (`sourceDamage`: a puller's acid). Each of several holds' rows
    // is prefixed by its option's id, so two holds never share a row id.
    const added = (held: (typeof holds)[number], prefix: string | null) => {
      const adds = (held.adds as Record<string, {effects?: unknown; sourceDamage?: unknown} | undefined>)[id];
      const rows = (Array.isArray(adds?.effects) ? adds.effects as Data[] : []).map((row, index) => (prefix
        ? {...structuredClone(row), id: `${prefix}:${String(row?.id ?? index)}`} : structuredClone(row)));
      return {rows, damage: Array.isArray(adds?.sourceDamage) ? structuredClone(adds.sourceDamage as Data[]) : []};
    };
    definition.check = escapeFrom(holds[0]!);
    if ( holds[0]!.noCheck ) {
      delete definition.check;
      definition.metadata = uncheckedMetadata(holds[0]!);
    }
    // The holds it may be used on, for Forbids and predicates (`escape:<the hold's Action id>`).
    const tags = [...new Set(holds.filter(held => held.actionId).map(held => `escape:${String(held.actionId)}`))];
    if ( tags.length ) definition.tags = tags;
    // Several holds: the player picks which, the highest DC preselected (Q93 (a) default). The required choice keeps that
    // hold's removal (keep-effect; none for a custom hold) and sets its check (set-check); the base check is the hardest's.
    if ( holds.length > 1 ) {
      const ids = holds.map((_held, index) => `escaped-${index + 1}`);
      const holdName = (held: (typeof holds)[number]) => (held.conditionId
        ? localize((WILDPATH as {CONDITIONS?: Record<string, {name?: string}>}).CONDITIONS?.[held.conditionId]?.name ?? held.conditionId)
        : held.name);
      // An added row is kept with its hold's removal (keep-effect's `keep`); its damage is the option's add-source-damage.
      const adds = holds.map((held, index) => added(held, ids[index]!));
      const addedIds = adds.map(add => add.rows.map(row => String(row.id)));
      definition.effects = holds.flatMap((held, index) => [...removal(held, ids[index]!), ...adds[index]!.rows]);
      const keep = addedIds.flat().length ? {keep: Object.fromEntries(ids.map((value, index) => [value, [value, ...addedIds[index]!]]))} : {};
      definition.configuration = [{id: "hold", type: "select-one", label: "WILDPATH.COMMON.EscapeHold", required: true,
        defaultValue: ids[0], effects: [{type: "keep-effect", effectIds: [...ids, ...addedIds.flat()], ...keep}],
        options: holds.map((held, index) => ({id: ids[index], value: ids[index], label: held.noCheck ? "WILDPATH.COMMON.EscapeHoldFree"
          : (legacyRules && held.grappler) ? "WILDPATH.COMMON.EscapeHoldContest" : "WILDPATH.COMMON.EscapeHoldOption",
          labelData: {condition: holdName(held), dc: dcOf(held, bestSkill(held))}, effects: [{type: "set-check", check: escapeFrom(held), ...(held.noCheck ? {metadata: uncheckedMetadata(held)} : {})},
            ...(adds[index]!.damage.length ? [{type: "add-source-damage", damage: adds[index]!.damage}] : [])]}))}];
    } else {
      const {rows, damage} = added(holds[0]!, null);
      definition.effects = [...removal(holds[0]!, "escaped"), ...rows];
      if ( damage.length ) definition.sourceDamage = damage;
    }
  }
  // Slip and Stand: their feet of movement, no check; the runtime deletes what it ends (endEffectsWhenEscaped), and its
  // `escapeAdds.slip` rows apply (a corpse's exit, Prone).
  if ( slipped ) {
    definition.costs = movementCosts(slipped.feet);
    definition.metadata = {...(definition.metadata as Data | undefined), endsEffects: slipped.endsEffects};
    definition.effects = Array.isArray(slipped.adds?.effects) ? structuredClone(slipped.adds.effects as Data[]) : [];
    if ( Array.isArray(slipped.adds?.sourceDamage) ) definition.sourceDamage = structuredClone(slipped.adds.sourceDamage as Data[]);
  }
  if ( helpsUp ) definition.metadata = {endsEffects: helpedOutOf(creature, other, query)};
  if ( id === "dip" ) {
    const {DIPS} = WILDPATH as unknown as {DIPS: Record<string, {faces: number; rounds: number}>};
    definition.effects = dips.map(damageType => {
      const {faces, rounds} = DIPS[damageType] ?? DIPS.fire!;
      return {id: `dipped-${damageType}`, type: "effect", name: `${localize("WILDPATH.COMMON.Dipped")} (${localize(damageTypeKey(damageType))})`, slug: "dipped", img: entry.img,
        duration: {value: rounds, units: "rounds", expiry: "sourceTurnStart"}, endsWhen: WASHED_OFF,
        ruleElements: [{schemaVersion: 1, id: "dipped", type: "ExtraDamage", predicate: {tagsAny: ["weapon:{{weapon}}"]},
          data: {domains: ["damage.weapon"], expression: {type: "dice", number: 1, faces}, damageType}}]};
    });
    if ( dips.length > 1 ) (definition.configuration as Data[]).push({id: "source", type: "select-one", label: "WILDPATH.COMMON.DipIn", required: true,
      defaultValue: `dipped-${dips[0]!}`, effects: [{type: "keep-effect", effectIds: dips.map(type => `dipped-${type}`)}],
      options: dips.map(type => ({id: `dipped-${type}`, value: `dipped-${type}`, label: damageTypeKey(type)}))});
  }
  if ( bonusJump && (id === "jump") ) {
    const feet = bonusJumpDistance(creature as Parameters<typeof bonusJumpDistance>[0])!;
    Object.assign(definition, {costs: structuredClone(BONUS_ACTION), metadata: {...(definition.metadata as Data), jump: {feet}},
      effects: [{id: "leaping", type: "effect", name, slug: "leaping", img: entry.img, duration: UNTIL_TURN_END, endsWhen: "moves",
        ruleElements: [{schemaVersion: 1, id: "leap", type: "Modifier", data: {domains: ["jump.leap"], modifierType: "untyped", value: feet}}]}]});
  }
  if ( burning ) definition.metadata = {endsEffects: burning.map(effect => effect.id)};
  if ( skills.length ) definition.configuration = [{id: "skill", type: "select-one", label: "WILDPATH.COMMON.AssistSkill", required: true,
    options: skills.map(skill => ({id: skill, value: skill, label: localize((WILDPATH as {SKILLS?: Record<string, {label?: string}>}).SKILLS?.[skill]?.label
      ?? skill)})), effects: [{type: "bindChoice"}]}];
  // A grapple's escape DC is the grappler's own: 8 + Might modifier + Proficiency Bonus (2024), kept on its Grappled, which
  // ends once its grappler is Incapacitated or farther away than it reached.
  if ( id === "grapple" ) {
    const reach = GRAB.range.distance.value + (Number((creature as {getStatistic?(domains: string[]): {totalModifier?: number} | null}).getStatistic?.(["reach"])?.totalModifier) || 0);
    const metadata: Data = {endsWhen: [{when: "incapacitated", of: "source"}, {when: "sourceFar", feet: reach}],
      ...(legacyRules ? {escapeContest: true} : {})};
    const might = (actorAbilityModifier as (actor: unknown, ability: string) => number | null)(creature, "might");
    const proficiency = (actorProficiencyBonus as (actor: unknown) => number)(creature);
    if ( Number.isFinite(might) && Number.isFinite(proficiency) ) metadata.escapeDC = 8 + Number(might) + Number(proficiency);
    (definition.effects as Data[])[0]!.metadata = metadata;
  }
  const action = {id: `common-${id}`, uuid: `common:${id}`, type: "action", name, img: entry.img, flags, activationCost: {},
    system: {active: true, definition}, actor};
  // What it costs, as the action bar reads it (an Item's data model would give `getActivationCost()`): as its creature
  // can pay it now (an Unarmed Strike from Extra Attack's pool).
  const read = definitionOf(action).definition ?? definition;
  if ( ["readyspell", "dip"].includes(id) && !((read.configuration as Array<{options?: unknown[]}>)[0]!.options?.length) ) return null;
  action.activationCost = costOf(read);
  return action;
}
