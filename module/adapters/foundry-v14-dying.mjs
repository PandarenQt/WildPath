import { mutationTargetIdentity } from "../helpers/mutation-target.mjs";
import { resolveTargetLookupValue, sameTargetRefs, targetLookupRefs } from "../helpers/target-actor-refs.mjs";
import { creatureFacts } from "../helpers/creature-facts.mjs";
import { creaturesWithEffects, runAuthorityAction, tokenSource } from "./foundry-v14-automation-dispatcher.mjs";
import { zeroHpFor, beginPhase, killsAtZeroFor } from "./foundry-v14-zero-hp.mjs";
import { foundryActorSystemSnapshot } from "./foundry-v14-actor-system-adapter.mjs";
import { commitActorResourceMutationPlan } from "../resolvers/resource-resolver.mjs";
import { creatureToken, creatureTokens } from "./foundry-v14-creature-tokens.mjs";
import { summonTokenOf } from "../helpers/related-creatures.mjs";
import { summonEnded } from "./foundry-v14-summons.mjs";
import { effectsFrom, endsOn, itemCounts, ruleAttuned, summonedOwners } from "../helpers/effect-sources.mjs";
import { isObject } from "../helpers/crafting.mjs";
import { combatTurnKey } from "../helpers/combat.mjs";
import { damageFacts } from "../helpers/damage-facts.mjs";
import { tokensHostile } from "./foundry-v14-hostility.mjs";
import { foundryTokenCreatureSize } from "./foundry-v14-tactical-grid-adapter.mjs";
import { rolledTargets } from "../helpers/forced-movement.mjs";
import { hiddenSpeaker } from "../helpers/entity-refs.mjs";
import { standsNoChance } from "../resolvers/durability-resolver.mjs";
import { KNOCKED_OUT, isDying, knockOutEffects, savesForDeath } from "../helpers/death-saves.mjs";
export const DEATH_SAVE_DC = 10;
const RESET = Object.freeze({ successes: 0, failures: 0 });
const STABLE = Object.freeze({ successes: 3, failures: 0 });
const DAMAGE = new Set(["damage", "durabilityDamage"]);
/** A plan's damage after its creature's defenses, more than its Hit Points included. */
const damageResultOf = (entry) => entry.plan?.metadata?.damageResult;
const carriesTrigger = ({ disabled, system }, event = "damage.taken") => !disabled && (system?.active !== false)
    && (system?.ruleElements ?? []).some(rule => (rule.type === "Trigger") && (rule.data?.event === event));
const factsOf = damageFacts;
// The untyped lookup helpers; these are the only places their shapes are asserted.
const lookupActor = resolveTargetLookupValue;
const refsOf = targetLookupRefs;
const HEALING = new Set(["healing", "durabilityHealing"]);
/** What a change to a creature's health means under the dying rules, or null when nothing follows. */
export function dyingAfterChange({ change, critical = false, character = true, deathSaves = RESET }) {
    const from = Number(change.from) || 0;
    const to = Number(change.to) || 0;
    const max = Number(change.max) || 0;
    const amount = Number(change.amount) || 0;
    if (DAMAGE.has(String(change.type)) && (amount > 0)) {
        if ((from > 0) && (to === 0)) {
            // Massive damage: what is left after reaching 0 is at least the maximum.
            if (!character || ((Number(change.overflow) || 0) >= max))
                return { die: true };
            return { unconscious: true, deathSaves: { ...RESET } };
        }
        if (from === 0) {
            if (!character || (amount >= max))
                return { die: true };
            // 2024: a stable creature that takes damage stops being stable, and its death saves start over.
            const counted = deathSaves.successes >= 3 ? RESET : deathSaves;
            const failures = counted.failures + (critical ? 2 : 1);
            return failures >= 3 ? { die: true } : { deathSaves: { ...counted, failures } };
        }
    }
    if (HEALING.has(String(change.type)) && (from === 0) && (to > 0))
        return { wake: true, deathSaves: { ...RESET } };
    return null;
}
/** 2024: a stable creature regains 1 health after 1d4 hours. World time counts, and so do the hours of its rests. */
export function stableRecovered(since, worldTime) {
    if (!since)
        return false;
    const waited = ((Number(worldTime) || 0) - (Number(since.worldTime) || 0)) + ((Number(since.restHours) || 0) * 3600);
    return waited >= (Math.max(1, Number(since.hours) || 1) * 3600);
}
/** A death save: 10 or higher (`dc`: what the world's setting asks) succeeds; a natural 1 is two failures; a natural 20 brings the creature back with 1. */
export function deathSaveResult({ natural, total, deathSaves = RESET, dc = DEATH_SAVE_DC }) {
    if (natural === 20)
        return { heal: 1, wake: true, deathSaves: { ...RESET } };
    // The third success makes the creature stable (successes 3), and its failures reset (2024).
    if ((natural !== 1) && (total >= dc))
        return { deathSaves: deathSaves.successes >= 2 ? { ...STABLE }
                : { ...deathSaves, successes: deathSaves.successes + 1 } };
    const failures = deathSaves.failures + (natural === 1 ? 2 : 1);
    return failures >= 3 ? { die: true } : { deathSaves: { ...deathSaves, failures } };
}
/** The lowest d20 that counts as a 20 on `actor`'s death saves (`RollOutcome` critical-range on `save.death`). */
function deathSaveCritical(actor) {
    const outcomes = actor.getRollOutcomes?.(["save.death"]) ?? [];
    return Math.min(20, ...outcomes.filter(entry => entry.outcome === "critical-range").map(entry => Number(entry.threshold)).filter(Number.isFinite));
}
/** What an Action's `deathSaves` makes of a dying creature's: a third failure is death, a third success stability. */
export function changedDeathSaves(spec, deathSaves) {
    // A failure given a stable creature starts its saves over, as damage does.
    const from = ((deathSaves.successes >= 3) && ((spec.failures?.add ?? 0) > 0)) ? RESET : deathSaves;
    const [failures, successes] = ["failures", "successes"].map(key => Math.min(Math.max(spec[key]?.set ?? (from[key] + (spec[key]?.add ?? 0)), 0), 3));
    if (failures >= 3)
        return { die: true };
    return { deathSaves: (successes >= 3) ? { ...STABLE } : { successes, failures } };
}
/** A stopping rule read as its creature's turn ends, whose stopping damage counts until then. */
const atTurnEnd = (rule) => rule.data?.event === "turn.ended";
/** Whether a rule that lowers one of its ability scores (`AbilityScore` with `fatal`) finds it at 0. */
const drainedOut = (actor) => (actor.getAbilityScoreChanges?.() ?? [])
    .some(change => change.fatal && (Number(actor.system.abilities?.[change.ability]?.value ?? 1) <= 0));
const hitPoints = (actor) => Number(actor.system.resources?.health?.value) || 0;
const ofDeadSource = effectsFrom;
const endsWithSource = (effect) => endsOn(effect, "sourceDies") !== null;
/**
 * A creature's Regeneration: `turn.started` Triggers on its active features that name the damage that stops them
 * (`stoppedBy`) or put off its death at 0 health until its turn starts (`deferDeath`); a `turn.ended` one naming
 * `stoppedBy` too (a Hydra's regrowing heads). Not a suppressed one (itemCounts).
 */
const regenerationsOf = (actor) => [...(actor.items ?? [])].filter(item => itemCounts(item, actor))
    .flatMap(item => (item.system?.ruleElements ?? []).filter(rule => ruleAttuned(rule, item)))
    .filter(rule => (rule.type === "Trigger") && (rule.enabled !== false) && (rule.data?.stoppedBy?.length || rule.data?.deferDeath));
const hasCondition = (actor, id) => [...actor.effects].some(effect => effect.system?.type === id);
/** Exhaustion's sixth level is death. */
const diesOfExhaustion = (effect) => (effect.system?.type === "exhaustion")
    && ((Number(effect.system.level) || 0) >= 6);
const exhaustedToDeath = (actor) => [...actor.effects].some(diesOfExhaustion);
const deathSavesOf = (actor) => ({ successes: Number(actor.system.deathSaves?.successes) || 0,
    failures: Number(actor.system.deathSaves?.failures) || 0 });
/**
 * What a health change means for `actor` under its own dying rule. Damage that `kills` at 0 (killsAtZeroFor) is any creature's
 * death there, as if it made no death saves, and no Regeneration puts it off. Damage that leaves it `stable` at 0
 * (stableAtZero) drops any creature Unconscious and stable instead, as one it `knockOut`s in 2014, which keeps 1 in 2024; massive damage still kills.
 * The preview of an Action reads it too (foundryActionOutcomes).
 */
export function dyingConsequence(actor, change, { critical = false, kills = false, stable = false, knockOut = false, legacyRules = false } = {}) {
    if ((stable || knockOut) && !kills) {
        const own = dyingAfterChange({ change, critical });
        if (own?.unconscious)
            return (knockOut && !legacyRules) ? { knockedOut: true } : { unconscious: true, deathSaves: { ...STABLE }, atZero: true };
        // More of the attack that knocked it out (a smite went first): it already lies there, stable or kept at 1.
        const out = (actor.flags?.wildpath?.stableSince?.atZero === true) || (hitPoints(actor) > 0);
        if (knockOut && out && own?.deathSaves)
            return null;
    }
    const consequence = dyingAfterChange({ change, critical, character: !kills && savesForDeath(actor), deathSaves: deathSavesOf(actor) });
    // A creature whose Regeneration puts off its death lies at 0 until its turn starts.
    if (consequence?.die && !kills && !savesForDeath(actor) && regenerationsOf(actor).some(rule => rule.data?.deferDeath)) {
        return { unconscious: true };
    }
    return consequence;
}
/** 1d4 hours, rolled with Foundry's dice. */
async function rollStableHours() {
    const Roll = globalThis.Roll;
    return Roll ? (await new Roll("1d4").evaluate()).total : 1 + Math.floor(Math.random() * 4);
}
export function createFoundryDying({ game, coordinator, resolveAction, logger = globalThis.console, rollHours = rollStableHours, fromUuid = uuid => globalThis.fromUuid?.(uuid), removeTokens = async () => { }, endWithSource = async () => { } }) {
    let sequence = 0;
    /**
     * The creatures an Action this client committed gave Exhaustion 6 (its effect write's `wildpath.byAction`), killed with
     * that Action's killed by its afterResolution rather than by the effect hook mid-Action. One no afterResolution took (a
     * rolled-back Action's) is settled by the next settleDeaths if it still has Exhaustion 6.
     * shortcut: that next settleDeaths may be another creature's Action or a reaction finishing first, which settles it
     * before its own Action's other steps; key the set by resolution if Actions overlapping that way shows in play.
     */
    const exhaustedByAction = new Set();
    /**
     * Those a reaction killed whose leaving Tokens wait for the Action it answers (settleDeaths' `answered`).
     * shortcut: a move has no settleDeaths of its own, so a mover's Token leaves with the next one; settle as a move ends if that shows in play.
     */
    const leaving = new Set();
    // The damage each listening creature took this combat turn, by Actor UUID (dispatchDamageTaken).
    // shortcut: kept in memory, so a GM reload mid-turn starts the turn's total over; persist it if that shows in play.
    const turnDamage = new Map();
    const isActiveGM = () => game.users?.activeGM?.id === game.user.id;
    // Three failures count at 0 Hit Points only: one brought back (its Dead gone, healed) is alive before onDeadEnded resets them.
    const isDead = (actor) => hasCondition(actor, "dead")
        || ((deathSavesOf(actor).failures >= 3) && (hitPoints(actor) === 0));
    const worldTime = () => Number(game.time?.worldTime) || 0;
    const legacyRules = () => game.settings?.get("wildpath", "rulesVersion") === "2014";
    /** What a death save must reach, a world setting (deathSaveDC). */
    const deathSaveDC = () => {
        const dc = game.settings?.get("wildpath", "deathSaveDC");
        return (Number.isInteger(dc) && (Number(dc) > 0)) ? Number(dc) : DEATH_SAVE_DC;
    };
    /** A world setting (exhaustionAtZero): dropping to 0 Hit Points gives a level of Exhaustion. */
    const exhaust = async (actor) => {
        if ((game.settings?.get("wildpath", "exhaustionAtZero") === true)
            && !actor.getConditionImmunities?.().includes("exhaustion"))
            await actor.toggleCondition("exhaustion");
    };
    /** A creature just became stable: it starts waiting 1d4 hours to regain 1 health. */
    async function markStable(actor, atZero = false) {
        if (actor.flags?.wildpath?.stableSince)
            return;
        // `atZero`: an Action's stableAtZero left it so, which spares one that makes no death saves at its turn start.
        await actor.setFlag("wildpath", "stableSince", { worldTime: worldTime(), hours: await rollHours(), ...(atZero ? { atZero: true } : {}) });
    }
    async function clearStable(actor) {
        if (actor.flags?.wildpath?.stableSince)
            await actor.unsetFlag("wildpath", "stableSince");
    }
    const tellSummoner = (actor) => summonEnded(summonTokenOf(actor, game), "dropped", { game: globalThis.game ?? game, logger });
    /** It dropped to 0 Hit Points: its summoner's `summon.ended` Triggers, and its own and its neighbours' on `creature.downed`. */
    async function downed(actor) {
        tellSummoner(actor);
        await raise("creature.downed", actor, undefined, "Wild Path | A drop trigger failed");
    }
    async function markDefeated(actor, defeated) {
        for (const combat of game.combats ?? []) {
            for (const combatant of combat.combatants) {
                if ((combatant.actor?.uuid === actor.uuid) && (Boolean(combatant.defeated) !== defeated))
                    await combatant.update({ defeated });
            }
        }
    }
    /** Dead: 0 health, three failed death saves, and Defeated (the Token's dead overlay and every Combatant). */
    async function die(actor) {
        // A death no damage brought (one that did was told by afterPlans).
        const standing = hitPoints(actor) > 0;
        await actor.update({ "system.resources.health.value": 0, "system.deathSaves": { successes: 0, failures: 3 } });
        await clearStable(actor);
        const defeated = globalThis.CONFIG?.specialStatusEffects?.DEFEATED ?? "dead";
        if (!hasCondition(actor, defeated))
            await actor.toggleStatusEffect(defeated, { active: true, overlay: true });
        await markDefeated(actor, true);
        if (standing)
            await downed(actor);
        // What it does as it dies (a mephit's Death Burst): its automatic triggers on `creature.died`.
        await raise("creature.died", actor, undefined, "Wild Path | A death trigger failed");
    }
    /** `actor`'s automatic triggers on `type`; a failing trigger is logged, not thrown, so the dying rules still finish. */
    async function raise(type, actor, data, failure, tags = []) {
        try {
            await globalThis.game?.wildpath
                ?.automation?.dispatch?.(type, { actor, token: creatureToken(actor, game), ...(data ? { data } : {}), ...(tags.length ? { tags } : {}) });
        }
        catch (error) {
            logger.warn(failure, error);
        }
    }
    /**
     * What ends with a creature's death, settled once nothing still runs on it: its lasting areas that end with it
     * (`endWithSource`), first so nobody is saved against again; the effects it gave that end with it (endsOn
     * `"sourceDies"`: a row's `metadata.endsWhen`), on any creature; then its Tokens flagged
     * `flags.wildpath.leavesAtDeath: true`, removed with their Combatants (`removeTokens`). A broken object that still holds
     * gear (a chest) keeps its Token, to be searched as a dead creature is: an unlinked Token's Items go with it.
     */
    async function settle(actor, answered = null) {
        try {
            await endWithSource(actor);
            // Before its Tokens go, as effectsFrom knows the giver by them.
            // shortcut: effectsFrom skips disabled effects, so one suppressed as its giver dies stays; include them if a
            // suppressed sourceDies effect turns up.
            for (const holder of creaturesWithEffects(game)) {
                if (![...holder.effects].some(effect => endsWithSource(effect)))
                    continue;
                const ended = ofDeadSource(holder, actor, game).filter(endsWithSource).map(effect => effect.id);
                if (ended.length)
                    await holder.deleteEmbeddedDocuments?.("ActiveEffect", ended, { wildpath: { endedBy: "sourceDies" } });
            }
            const holdsGear = (actor.system.details?.type === "object") && [...(actor.items ?? [])].some(isObject);
            const leavers = holdsGear ? [] : creatureTokens(actor).filter(token => token.flags?.wildpath?.leavesAtDeath === true);
            if (leavers.length && answered) {
                const { source, targets } = answered;
                const refs = [source, ...(targets ?? [])].map(ref => ref?.tokenId ?? null);
                if (creatureTokens(actor).some(token => refs.includes(token.id))) {
                    leaving.add(actor.uuid);
                    return;
                }
            }
            for (const token of leavers) {
                if (token.parent)
                    await removeTokens(token.parent, [token.id]);
            }
        }
        catch (error) {
            logger.warn("Wild Path | Settling a death failed", error);
        }
    }
    /**
     * A death its condition damage brought in a turn start ends its creature's lasting areas at once (Combat, right after
     * `afterPlans`), so none of them answers that turn start; the rest of its settling waits for `onTurnStart`, whose
     * settle finds those areas gone.
     */
    async function endAreas(actor) {
        if (!isActiveGM())
            return;
        try {
            await endWithSource(actor);
        }
        catch (error) {
            logger.warn("Wild Path | Settling a death failed", error);
        }
    }
    /**
     * The creatures an Action killed (its `killed`), settled last in the runtime's afterCompleted, before the follow-ups
     * it starts and does not await (the active GM); first, an Action's Exhaustion 6 no afterResolution took dies with them.
     * With `answered`, the event a reaction answers: the Tokens of a creature in it stay until the next Action's, as the
     * one going on still writes to it (it pays, its hit lands).
     */
    async function settleDeaths(actorUuids, answered = null) {
        if (!isActiveGM())
            return;
        const left = [...exhaustedByAction];
        exhaustedByAction.clear();
        const exhausted = [];
        for (const uuid of left) {
            const actor = await fromUuid(uuid);
            if (actor && exhaustedToDeath(actor) && await apply(actor, { die: true }))
                exhausted.push(uuid);
        }
        const waited = answered ? [] : [...leaving];
        if (!answered)
            leaving.clear();
        for (const uuid of new Set([...actorUuids, ...exhausted, ...waited])) {
            const actor = await fromUuid(uuid);
            // One brought back meanwhile stays.
            if (actor && (!waited.includes(uuid) || isDead(actor)))
                await settle(actor, answered);
        }
    }
    /** True when it killed `actor`: one already dead (a corpse, even one healed since) is never killed again. */
    async function apply(actor, given, notHealing = false) {
        if (!given || isDead(actor))
            return false;
        // A creature that can't regain Hit Points (Chill Touch) neither heals nor wakes, and its death saves don't start over;
        // Hit Points gained with their maximum (Aid) are no healing.
        const blocked = !notHealing && (actor.system?.resourceCaps?.healing === 0)
            && Boolean(given.heal || given.wake);
        const { deathSaves: _reset, ...kept } = given;
        const consequence = blocked ? { ...kept, heal: 0, wake: false } : given;
        if (consequence.die) {
            await die(actor);
            return true;
        }
        if (consequence.knockedOut) {
            await knockedOut(actor);
            return false;
        }
        const update = {};
        if (consequence.deathSaves)
            update["system.deathSaves"] = consequence.deathSaves;
        if (consequence.heal)
            update["system.resources.health.value"] = consequence.heal;
        if (Object.keys(update).length)
            await actor.update(update);
        // Stability starts the wait for 1 health; healing, waking or a death save starting over ends it.
        if ((consequence.deathSaves?.successes ?? 0) >= 3)
            await markStable(actor, consequence.atZero === true);
        else if (consequence.deathSaves || consequence.heal || consequence.wake)
            await clearStable(actor);
        if (consequence.unconscious && !hasCondition(actor, "unconscious"))
            await actor.toggleCondition("unconscious");
        if (consequence.unconscious)
            await exhaust(actor);
        if (consequence.wake && hasCondition(actor, "unconscious"))
            await actor.toggleCondition("unconscious", { levels: -1 });
        return false;
    }
    /**
     * 2024: a creature a melee attack knocks out keeps 1 Hit Point and is Unconscious until it regains any, a Short Rest
     * (1 hour) is over, or another creature gives it first aid (Free: a DC 10 Medicine check).
     */
    async function knockedOut(actor) {
        // Kept at 1 is no healing (rescueAtZero).
        await actor.update.call(actor, { "system.resources.health.value": 1 }, { wildpath: { notHealing: true } });
        // Already out, by a smite on the same hit.
        if (knockOutEffects(actor).length)
            return;
        const token = creatureToken(actor, game);
        const where = tokenSource(token);
        const label = game.i18n?.localize("WILDPATH.DYING.KnockedOut") ?? "Knocked out";
        await runAuthorityAction({ coordinator, resolveAction, logger, senderUserId: game.user.id,
            resolutionId: `knock-out:${actor.uuid}:${++sequence}`, label, actorRef: actor.uuid, source: where, target: { actorRef: actor.uuid, ...where },
            definition: { schemaVersion: 1, id: KNOCKED_OUT, label, costs: { allOf: [] }, effects: [{ id: "knocked-out", type: "condition",
                        conditionId: "unconscious", duration: { value: 1, units: "hours" },
                        metadata: { endsWhen: "healed", escapeDC: 10, escapeSkills: ["medicine"], escapeByOthers: "only" } }] } });
    }
    /**
     * The damage types that stop a creature's Regeneration, recorded when it takes them (more than 0); they count until
     * its next turn starts.
     */
    async function recordStoppingDamage(actor, entry) {
        const stopping = new Set(regenerationsOf(actor).flatMap(rule => rule.data?.stoppedBy ?? []));
        const taken = (entry.plan
            ?.metadata?.damageResult?.byDamageType) ?? {};
        const types = Object.entries(taken).filter(([type, amount]) => stopping.has(type) && (Number(amount) > 0)
            && !actor.flags?.wildpath?.damageTaken?.[type]).map(([type]) => type);
        if (types.length)
            await actor.update(Object.fromEntries(types.map(type => [`flags.wildpath.damageTaken.${type}`, true])));
    }
    /**
     * What a creature took, by type, for its own `damage.taken` automation triggers (a Flesh Golem's Aversion to Fire):
     * `event.data.damageTaken.<type>` is true for each type it took more than 0 of. Only a creature that has such a trigger
     * (on an Item or an effect), or an effect whose save its damage repeats, is dispatched for, so every other hit costs nothing.
     * `event.data.damage` is what this hit dealt it, every type together, beside `damageByType` and `dice` (damageFacts).
     * `event.data.damageThisTurn` is all it took this combat turn, this hit included, and `damageBeforeThisTurn` what it took
     * before this hit, so a Trigger can answer the hit that brings a turn's damage to a threshold (Jagged Sliver of Tarrasque
     * Tooth: "If you take 20 or more damage in one turn": `atLeast` the one and not the other). Outside combat each hit is
     * its own turn. `event.data.resolutionId` is the Action that dealt it, none outside one: an effect it gave does not
     * repeat its save at once (repeatSaveGroups). Its tags are that Action's own (`definition.tags`), which a Trigger's `match`
     * reads: damage passed on (`shared-damage`) is not passed on again.
     */
    async function dispatchDamageTaken(actor, entry, resolutionId = null, tags = [], damagerRef = null) {
        await dispatchTaken(actor, entry, resolutionId, tags, damagerRef);
        // `damage.subjected`: what it was dealt before its defenses, so one Immune to it answers too (an ooze that splits), and
        // whether this brought it to half its Hit Points (`becameBloodied`).
        if (![...summonedOwners(actor), ...(actor.items ?? []),
            ...(actor.effects ?? [])].some(owner => carriesTrigger(owner, "damage.subjected")))
            return;
        const change = (entry.plan ?? entry);
        const dealt = entry.plan?.metadata?.originalDamageResult ?? damageResultOf(entry);
        const facts = factsOf([dealt]);
        const half = (Number(change.max) || 0) / 2;
        const becameBloodied = ((Number(change.from) || 0) > half) && ((Number(change.to) || 0) <= half);
        if (!facts.damage && !becameBloodied)
            return;
        await raise("damage.subjected", actor, { ...facts, becameBloodied, ...(resolutionId ? { resolutionId } : {}) }, "Wild Path | A damage trigger failed");
    }
    /** `damage.taken` alone, after its defenses. */
    async function dispatchTaken(actor, entry, resolutionId = null, tags = [], damagerRef = null) {
        const listens = summonedOwners(actor).some(owner => carriesTrigger(owner)) || [...(actor.items ?? [])]
            .some(item => (item.system?.active !== false) && carriesTrigger(item))
            // An effect whose save its creature repeats as it takes damage (Dominate Person), or whose own Trigger answers it
            // (Oil's burning): the automation dispatcher runs both.
            || [...(actor.effects ?? [])]
                .some(effect => !effect.disabled && ((effect.flags?.wildpath?.conditionEffect?.metadata?.repeatSave?.onDamage === true)
                || carriesTrigger(effect)));
        if (!listens)
            return;
        const facts = factsOf([damageResultOf(entry)]);
        const types = Object.keys(facts.damageByType);
        if (!types.length)
            return;
        const amount = facts.damage;
        const turn = combatTurnKey(actor, game);
        const recorded = turnDamage.get(actor.uuid);
        const before = (turn && (recorded?.turn === turn)) ? recorded.amount : 0;
        if (turn)
            turnDamage.set(actor.uuid, { turn, amount: before + amount });
        await raise("damage.taken", actor, { damageTaken: Object.fromEntries(types.map(type => [type, true])),
            ...facts, damageThisTurn: before + amount, damageBeforeThisTurn: before, ...(resolutionId ? { resolutionId } : {}), ...(damagerRef ? { damagerRef } : {}) }, "Wild Path | A damage trigger failed", tags);
    }
    /**
     * The health changes `plans` committed on `actor` (a condition's damage at turn start). With `rescue`, damage outside
     * an Action that dropped it to 0 may keep it up first (rescueAtZero); an Action's own damage was checked before
     * commit, so `afterResolution` rescues only a drop its commit's rebase newly made (`zeroHpUnchecked`). True when they killed it.
     * A creature in a `hitPoints: "form"` form that drops to 0 drops its form instead (dropForm): `killed` collects a form
     * that died (an Action's), and `dropped` (shared across one Action's plans) skips its later plans. `apart`: its Triggers
     * on the damage (an ooze splitting) are not awaited, as they run Actions and a reaction's parent waits for it.
     * `spentWards`: the effects that kept a creature up earlier in the Action (zeroHpFor).
     */
    async function afterPlans(actor, plans = [], { critical = false, rescue = false, killed = null, dropped = new Set(), kills = false, stable = false, knockOut = false, definition = null, resolutionId = null, damagerRef = null, apart = false, spentWards = [] } = {}) {
        if (!actor || !isActiveGM())
            return false;
        let died = false;
        let fell = false;
        for (const entry of plans) {
            // shortcut: its later plans were its form's Hit Points, which dropForm left the form at 0, so they are dropped (a
            // second ray's failed death save on a body that makes them); carry them to the form if a table needs it.
            if (dropped.has(actor.uuid))
                break;
            const change = (entry.plan ?? entry);
            const type = String((entry.plan ? (change.type ?? entry.type) : entry.type) ?? "");
            const rescued = rescue && DAMAGE.has(type) && await rescueAtZero(actor, change, critical, definition, spentWards);
            // Kept up at 1, it still took the damage (a dominated Zombie's repeated save).
            if (DAMAGE.has(type))
                await recordStoppingDamage(actor, entry);
            if (DAMAGE.has(type)) {
                const told = dispatchDamageTaken(actor, entry, resolutionId, definition?.tags ?? [], damagerRef);
                if (apart)
                    told.catch(error => logger.warn("Wild Path | A damage trigger failed", error));
                else
                    await told;
            }
            if (rescued)
                continue;
            fell ||= DAMAGE.has(type) && ((Number(change.from) || 0) > 0) && ((Number(change.to) || 0) === 0);
            if (DAMAGE.has(type) && actor.transformation?.policy?.hitPoints && ((Number(change.amount) || 0) > 0)
                && ((Number(change.to) || 0) === 0)) {
                dropped.add(actor.uuid);
                await dropForm(actor, entry, { ...change, type }, critical, killed);
                continue;
            }
            died = await apply(actor, consequenceOf(actor, { ...change, type }, critical, kills, stable, knockOut), change.metadata?.notHealing === true) || died;
        }
        if (fell && !dropped.has(actor.uuid) && (hitPoints(actor) === 0)) {
            const told = downed(actor);
            if (!apart)
                await told;
        }
        return died;
    }
    /**
     * "It drops to 0 Hit Points" with no damage (2014: out of breath): nothing reduces it, but its own drop-to-0 rule may
     * keep it up, and what follows is its own dying rule. True when it died of it.
     */
    async function dropToZero(actor) {
        const health = actor.system.resources?.health;
        const from = Number(health?.value) || 0;
        if (!isActiveGM() || (from <= 0) || isDead(actor))
            return false;
        await actor.update({ "system.resources.health.value": 0 });
        const died = await afterPlans(actor, [{ type: "damage", from, to: 0, max: Number(health?.max) || from, amount: from, overflow: 0 }], { rescue: true });
        if (died)
            await settle(actor);
        return died;
    }
    const consequenceOf = (actor, change, critical, kills = false, stable = false, knockOut = false) => dyingConsequence(actor, change, { critical, kills, stable, knockOut, legacyRules: legacyRules() });
    /**
     * A creature whose Hit Points are its form's (`transform.hitPoints: "form"`: a possession) dropped to 0: not its own
     * dying rule but its form's. It reverts first, so it has its own Hit Points back and the form is given the 0 left (the
     * damage past 0 stays with the form); the form records the damage that stops its own Regeneration, then takes the
     * drop under its own rule (an NPC dies, one that makes death saves falls Unconscious, massive damage against the
     * maximum it lent kills either); last, the creature's `form.dropped` Triggers run with `{formRef, died, distance}`, `died`
     * true when the form is dead (also when its own Token was killed earlier in the Action), `distance` its `form.distance`
     * measured before the revert trades the Tokens back (absent without one). A form this drop killed counts
     * among an Action's `killed`, settled with them; outside an Action (a condition's damage at the creature's turn start)
     * it settles at once, as it is not the creature whose turn it is.
     */
    async function dropForm(actor, entry, change, critical, killed) {
        const { formRef: ref, hitPoints } = actor.transformation?.policy ?? {};
        const formRef = String(ref ?? "");
        const distance = actor.formDistance ?? null;
        await actor.revertTransformation?.();
        // `fresh`: the form is a stat block, which takes nothing. shortcut: damage past 0 is lost; carry it over when a form needs it.
        const form = ((formRef && !hitPoints?.fresh) ? await fromUuid(formRef) : null);
        // shortcut: only the dropping hit is recorded on the form, not stopping damage the creature took earlier that turn
        // while in it; record each hit on the form if a regenerating host turns up.
        if (form)
            await recordStoppingDamage(form, entry);
        if (form && await apply(form, consequenceOf(form, change, critical))) {
            if (killed)
                killed.push(form.uuid);
            else
                await settle(form);
        }
        await raise("form.dropped", actor, { formRef, died: !!form && isDead(form), ...((distance === null) ? {} : { distance }) }, "Wild Path | A form trigger failed");
    }
    /**
     * Damage outside an Action that dropped `actor` from above 0 to 0: its drop-to-0 rule (Relentless Endurance,
     * Relentless Rage, Undead Fortitude; zeroHpFor) may keep it up, against massive damage only one that also stops an
     * instant death (Death Ward). Its use is paid; a save is a
     * save-only authority Action on it, so the dice policy prompts its controller or rolls. True when it stayed up.
     */
    async function rescueAtZero(actor, change, critical = false, definition = null, spentWards = []) {
        if (!((Number(change.from) || 0) > 0) || ((Number(change.to) || 0) !== 0))
            return false;
        const massive = (Number(change.overflow) || 0) >= (Number(change.max) || 0);
        let system;
        try {
            system = foundryActorSystemSnapshot(actor);
        }
        catch {
            return false;
        }
        // The damaging Action's definition, so a rule its outright kill bars (notOn killed) is passed over as in planning.
        const metadata = (change.metadata ?? {});
        const verdict = metadata.dropVerdict ?? null;
        // Damage that leaves its target at 1 Hit Point (`leaves-one`) does, whatever else could.
        const rule = (verdict?.leavesOne != null) ? { name: verdict.leavesOne, mode: "set", hitPoints: 1 }
            : zeroHpFor(actor, system, { definition, instantDeath: massive, spentWards });
        if (!rule)
            return false;
        const byType = { ...(metadata.damageResult?.byDamageType ?? {}), ...(metadata.damageType ? { [metadata.damageType]: 1 } : {}) };
        if ((verdict?.leavesOne == null) && standsNoChance(rule, { critical, byType, verdict }))
            return false;
        const resolutionId = `zero-hp:${actor.uuid}:${++sequence}`;
        // Its use paid, by its payer (its effect's giver: `poolOf: "source"`), then the pools that changed raise `pool.changed`
        // (its use's last), not awaited.
        const payer = (!rule.payment?.payerRef || (rule.payment.payerRef === actor.uuid)) ? actor
            : await fromUuid(String(rule.payment.payerRef));
        if (!payer)
            return false;
        if (rule.payment?.plan && await commitActorResourceMutationPlan(payer, rule.payment.plan)) {
            void globalThis.game?.wildpath
                ?.automation?.raisePoolChanges?.({ actor: payer, plans: [rule.payment.plan], key: resolutionId })
                ?.catch(error => logger.warn("Wild Path | A pool trigger failed", error));
        }
        let kept = rule.mode !== "save";
        if (!kept) {
            const dc = rule.dc ?? ((Number(rule.dcPlusDamage) || 0) + (Number(change.amount) || 0));
            const token = creatureToken(actor, game);
            const where = tokenSource(token);
            const state = await runAuthorityAction({ coordinator, resolveAction, logger, senderUserId: game.user.id,
                resolutionId, label: String(rule.name ?? ""), actorRef: actor.uuid, source: where,
                target: { actorRef: actor.uuid, ...where }, definition: { schemaVersion: 1, id: "action:zero-hp-save", label: String(rule.name ?? ""),
                    costs: { allOf: [] }, save: { ability: rule.ability, dc: { value: dc } } } });
            kept = (state?.results?.saveResolution?.successes?.length ?? 0) > 0;
        }
        // Kept up at 1 is no healing: "can't regain Hit Points" (Chill Touch) doesn't stop it.
        if (kept)
            await actor.update.call(actor, { "system.resources.health.value": rule.hitPoints }, { wildpath: { notHealing: true } });
        // A ward from an effect (Death Ward) ends once it has kept its creature up.
        if (kept && rule.effectUuid)
            await (await globalThis.fromUuid?.(String(rule.effectUuid)))?.delete?.();
        // A phase that kept it up (a mythic creature's) begins.
        if (kept && rule.flag)
            await beginPhase(actor, rule);
        return kept;
    }
    /**
     * After an Action: each target whose health it changed, a critical hit counting as two failed saves at 0, and each it
     * gave the Dead condition (Divine Word; a Dead the GM toggles from the HUD is no Action's and stays a status), and each
     * its Exhaustion took to 6 (onEffectChanged left it to this Action). The uuids
     * of the creatures it killed (a `summon.fromKilled` Action raises them). Run once the Action has committed, so a
     * rolled-back Action kills no one. A completed reaction's comes with its state alone (afterChildCompleted).
     */
    async function afterResolution({ options, state }) {
        const killed = [];
        if (!isActiveGM())
            return killed;
        await stabilizeTargets({ options, state });
        const hits = state?.results?.attackResolution?.hits ?? [];
        const criticalRefs = hits.filter(hit => hit.outcome === "criticalHit").map(hit => refsOf(hit.target ?? {}));
        // Who failed its save, for a Trigger on the damage that asks (`failed-save`: a Helm of Brilliance).
        const failedRefs = (state?.results?.saveResolution?.failures ?? [])
            .map(result => refsOf(result.target ?? {}));
        const definition = state?.actionDefinition ?? null;
        const failing = definition && { ...definition, tags: [...(definition.tags ?? []), "failed-save"] };
        const dropped = new Set();
        // A ward one of its hits used is still on its creature (endEffectsAfterAction ends it), but answers no second hit.
        const spentWards = (state?.results?.zeroHp ?? []).filter(record => record.kept && record.effectUuid)
            .map(record => record.effectUuid);
        const stableAtZero = state?.actionDefinition?.stableAtZero === true;
        // Its user chose to knock out whom it drops: stable at 0 in 2014, at 1 Hit Point in 2024. An Action's own stableAtZero stays as written.
        const knockOut = !stableAtZero && (state?.input?.context?.knockOut === true);
        for (const entry of state?.mutationPlans ?? []) {
            const givesDead = (entry.type === "conditionEffect") && (entry.conditionId === "dead") && ((Number(entry.levels) || 0) > 0);
            // Any condition it gave: onEffectChanged put the creature in exhaustedByAction if that took it to its death, and an
            // ability score lowered to 0 may be one (`fatal`: a Shadow's Draining Swipe).
            const condition = !givesDead && (entry.type === "conditionEffect");
            if (!givesDead && !condition && !DAMAGE.has(String(entry.type)) && !HEALING.has(String(entry.type)))
                continue;
            if (entry.plan?.ok === false)
                continue;
            const target = mutationTargetIdentity((entry.target ?? entry.plan?.target ?? {}));
            const actor = await targetActor(options, target, entry);
            if (condition) {
                if (actor && (exhaustedByAction.delete(actor.uuid) || drainedOut(actor)) && await apply(actor, { die: true }))
                    killed.push(actor.uuid);
                continue;
            }
            if (givesDead) {
                // isDead already counts the committed status, so not `apply`; three failures mean it was dead already.
                if (actor && (deathSavesOf(actor).failures < 3)) {
                    await die(actor);
                    killed.push(actor.uuid);
                }
                continue;
            }
            if (await afterPlans(actor, [entry], { critical: criticalRefs.some(refs => sameTargetRefs(refsOf(target), refs)),
                rescue: entry.plan?.zeroHpUnchecked === true, spentWards, killed, dropped,
                apart: !options, definition: failedRefs.some(refs => sameTargetRefs(refsOf(target), refs)) ? failing : definition, resolutionId: state?.id ?? null,
                damagerRef: state?.source?.actorRef ?? null,
                kills: !!actor && killsAtZeroFor(state?.actionDefinition, actor),
                // A drop only the commit's rebase made (zeroHpUnchecked) is not one its whenDropped rows count, so not this either.
                stable: stableAtZero && (entry.plan?.zeroHpUnchecked !== true), knockOut }) && actor)
                killed.push(actor.uuid);
        }
        // After its own damage, whose drop to 0 starts the death saves over.
        killed.push(...await changeDeathSaves({ options, state }));
        return killed;
    }
    /**
     * The creatures a completed Action's damage took from above 0 Hit Points to 0 and that lie there now, each once: one
     * kept up (Relentless Endurance, Death Ward) has Hit Points again. Read after afterResolution, which settles a
     * rescue and a death, and before a dead creature's Token leaves. An object (objectActorData) or a vehicle is no creature.
     * shortcut: a possessed body dropped (dropForm) counts for nobody, as its creature has its own Hit Points back; add
     * the body here if a table needs it.
     */
    async function droppedBy({ options, state }) {
        const dropped = new Map();
        const dealt = new Map();
        if (!isActiveGM())
            return [];
        const sourceRef = state?.source?.tokenRef;
        const source = (sourceRef ? await fromUuid(String(sourceRef)) : null);
        for (const entry of state?.mutationPlans ?? []) {
            const change = (entry.plan ?? entry);
            if (!DAMAGE.has(String(entry.type)) || (entry.plan?.ok === false))
                continue;
            const target = mutationTargetIdentity((entry.target ?? entry.plan?.target ?? {}));
            // What the whole Action dealt it, more than its Hit Points included: its other hits count, not only the one that dropped it.
            const key = String(target.tokenId ?? target.actorRef ?? "");
            const { results, data } = dealt.get(key) ?? { results: [], data: { damage: 0, damageByType: {} } };
            results.push(damageResultOf(entry));
            Object.assign(data, factsOf(results));
            dealt.set(key, { results, data });
            if (!((Number(change.from) || 0) > 0) || ((Number(change.to) || 0) !== 0))
                continue;
            const actor = await targetActor(options, target, entry);
            if (!actor?.uuid || dropped.has(actor.uuid) || (hitPoints(actor) > 0))
                continue;
            const details = actor.system.details;
            if ((actor.type === "vehicle") || (details?.type === "object"))
                continue;
            const token = creatureToken(actor, game);
            dropped.set(actor.uuid, { actorRef: actor.uuid, actorId: actor.id, tokenId: target.tokenId ?? token?.id ?? null,
                // The same object its later hits add to.
                data: Object.assign(data, { killed: isDead(actor), ...creatureFacts(actor, "target"),
                    // ... whether it was an enemy of the Action's user, read before a dead creature's Token leaves.
                    hostile: Boolean(source && token && tokensHostile(source, token, game)), size: token ? foundryTokenCreatureSize(token) : null,
                    challenge: details?.threat ?? null }) });
        }
        return [...dropped.values()];
    }
    /**
     * A `stabilize` Action (2024: Spare the Dying, or an ally's DC 10 Medicine check) makes each dying target stable:
     * three successes, no failures. A failed check withholds it, as it withholds the Action's effects.
     */
    async function stabilizeTargets({ options, state }) {
        const definition = state?.actionDefinition;
        const results = state?.results;
        if ((definition?.stabilize !== true) || (results?.checkResolution?.success === false))
            return;
        for (const target of results?.actionResult?.context?.targets ?? []) {
            const actor = await targetActor(options, mutationTargetIdentity(target), target);
            if (!actor || isDead(actor) || !isDying(actor))
                continue;
            await actor.update({ "system.deathSaves": { ...STABLE } });
            await markStable(actor);
        }
    }
    /**
     * An Action's `deathSaves` (`{failures?, successes?, on?}`) on each creature at 0 Hit Points that makes death saves: with
     * a save, those that failed it (`on: "success"`: that made it), with an attack those it hit, however often, else its targets; a
     * failed check withholds it. The uuids of those it killed.
     */
    async function changeDeathSaves({ options, state }) {
        const definition = state?.actionDefinition;
        const results = state?.results;
        if (!isActiveGM() || !state || !definition?.deathSaves || (results?.checkResolution?.success === false))
            return [];
        const killed = [];
        const reached = new Set();
        for (const target of rolledTargets(state, definition, definition.deathSaves.on)) {
            const ref = mutationTargetIdentity(target);
            const actor = await targetActor(options, ref, target);
            if (!actor || reached.has(actor.uuid) || !savesForDeath(actor) || (hitPoints(actor) > 0))
                continue;
            reached.add(actor.uuid);
            if (await apply(actor, changedDeathSaves(definition.deathSaves, deathSavesOf(actor))))
                killed.push(actor.uuid);
        }
        return killed;
    }
    /**
     * Last in Combat's turn start: what follows from it for the dying (below), then a death in it settled, `died` being
     * one its condition damage brought earlier in it (`afterPlans`). Last, as removing a leaving Token and its Combatant
     * starts the next turn in Foundry, which must not happen while this one's steps still run on it.
     */
    async function onTurnStart({ combatant, died = false }) {
        const actor = combatant?.actor ?? null;
        const alive = !!actor && !isDead(actor);
        try {
            return await turnStart(combatant);
        }
        finally {
            if (actor && isActiveGM() && (died || (alive && isDead(actor))))
                await settle(actor);
        }
    }
    /**
     * After its own `turn.ended` Triggers: the damage that stops one read at its turn end ("unless it has taken Fire damage
     * since its last turn": a Hydra's heads) has counted, and counts again from now.
     */
    async function onTurnEnd({ combatant }) {
        const actor = combatant?.actor ?? null;
        if (!actor || !isActiveGM() || !actor.flags?.wildpath?.damageTaken)
            return;
        if (regenerationsOf(actor).some(atTurnEnd))
            await actor.unsetFlag("wildpath", "damageTaken");
    }
    /** At the start of its turn a dying character (0 health, not stable, not dead) rolls its death save. */
    async function turnStart(combatant) {
        const actor = combatant?.actor ?? null;
        if (!actor || !isActiveGM())
            return null;
        const regenerations = regenerationsOf(actor);
        // One an Action's stableAtZero left stable lies at 0, whatever its own rule.
        const lies = actor.flags?.wildpath?.stableSince?.atZero === true;
        if (regenerations.length) {
            // "It dies only if it starts its turn with 0 Hit Points and doesn't regenerate": its Regeneration has run by now.
            if (regenerations.some(rule => rule.data?.deferDeath) && !savesForDeath(actor) && !isDead(actor) && !lies
                && (hitPoints(actor) === 0))
                await die(actor);
            // The damage that stopped it counted for this turn start only; one read at its turn end clears there (onTurnEnd).
            if (actor.flags?.wildpath?.damageTaken && regenerations.some(rule => !atTurnEnd(rule)))
                await actor.unsetFlag("wildpath", "damageTaken");
        }
        // One lying Unconscious at 0 that no longer makes death saves (a swayed swarm its piper's Player no longer controls)
        // dies as its turn starts, as it would have dropping to 0 then; a stable one (stableAtZero) lies there.
        if (!savesForDeath(actor) && !isDead(actor) && hasCondition(actor, "unconscious")
            && (hitPoints(actor) === 0) && !lies)
            await die(actor);
        if (!savesForDeath(actor) || isDead(actor))
            return null;
        if (hitPoints(actor) > 0 || (deathSavesOf(actor).successes >= 3))
            return null;
        // "It makes no death saves" while a `ResourceCap` of 0 on `deathSaves` lasts: it lies there, still hurt by damage.
        if (actor.system.resourceCaps?.deathSaves === 0)
            return null;
        const token = combatant?.token ?? null;
        const dc = deathSaveDC();
        const label = game.i18n?.localize("WILDPATH.DYING.DeathSave") ?? "Death Saving Throw";
        const self = { actorRef: actor.uuid, ...tokenSource(token) };
        const state = await runAuthorityAction({ coordinator, resolveAction, logger, senderUserId: game.user.id,
            resolutionId: `death-save:${actor.uuid}:${++sequence}`, label, actorRef: actor.uuid,
            source: tokenSource(token), target: self,
            definition: { schemaVersion: 1, id: "action:death-saving-throw", label, costs: { allOf: [] }, tags: ["death-save"],
                save: { ability: "death", dc: { value: dc } } } });
        const result = state?.results?.saveResolution?.results?.[0];
        const roll = Number.isFinite(Number(result?.roll?.total ?? NaN)) ? result.roll : null;
        // Made to succeed (a test offer) or decided without a roll (a rule's automatic outcome): one plain success or failure.
        const decided = Boolean(result?.succeededInstead || result?.automatic);
        if (!roll && !decided)
            return null;
        // Its d20 as it counts (Trance of Order: a floored natural 1 is no double failure).
        const rolled = roll ? Math.max(Number(roll.die ?? roll.natural), Number(roll.naturalMinimum) || 0) : null;
        // One in its `critical-range` on death saves counts as a 20 (a Champion's Defy Death: 18).
        const natural = ((rolled !== null) && (rolled >= deathSaveCritical(actor))) ? 20 : rolled;
        const total = roll ? Number(roll.total) : null;
        const success = decided ? result.success === true : (natural === 20) || ((natural !== 1) && (total >= dc));
        const consequence = deathSaveResult({ dc, ...(decided ? { natural: 0, total: success ? dc : 0 } : { natural: natural, total: total }),
            deathSaves: deathSavesOf(actor) });
        // The save's own card is out by now, and reads "Failed save" for the third as for the first.
        if (await apply(actor, consequence))
            await tellDeath(actor, token);
        // Its own Triggers on the save, once its outcome counts: what it rolled, and where that leaves it.
        const { successes, failures } = deathSavesOf(actor);
        await raise("deathSave.resolved", actor, { success,
            natural: roll ? Number(roll.die ?? roll.natural) : null, total, margin: (total === null) ? null : total - dc,
            successes, failures, stable: successes >= 3, died: consequence.die === true }, "Wild Path | A death save trigger failed");
        return consequence;
    }
    /** Everyone is told that a failed death save killed `actor`, by its name only where its Token is not hidden. */
    async function tellDeath(actor, token) {
        const { ChatMessage, foundry } = globalThis;
        if (!ChatMessage || !foundry)
            return;
        const someone = game.i18n?.localize("WILDPATH.REACTIONS.Event.Someone") ?? "";
        const hidden = hiddenSpeaker(token, someone);
        const name = hidden ? someone : (token?.name ?? actor.name ?? "");
        await ChatMessage.create({ speaker: hidden ?? ChatMessage.getSpeaker({ actor, token }),
            content: `<p>${foundry.utils.escapeHTML(game.i18n?.format?.("WILDPATH.DYING.Died", { name }) ?? "")}</p>` });
    }
    /** A stable creature that has waited long enough regains 1 health and wakes (2024); one no longer dying stops waiting. */
    async function recoverIfDue(actor, now = worldTime()) {
        const since = actor.flags?.wildpath?.stableSince;
        if (!since)
            return false;
        if (isDead(actor) || (hitPoints(actor) > 0)) {
            await clearStable(actor);
            return false;
        }
        if (!stableRecovered(since, now))
            return false;
        await apply(actor, { heal: 1, wake: true, deathSaves: { ...RESET } });
        return true;
    }
    /** A rest's hours count toward a stable creature's wait (tables that do not advance world time still recover); any rest
     * is the hour that wakes one knocked out in 2024. */
    async function restHours(actor, hours) {
        const out = knockOutEffects(actor).map(effect => effect.id);
        if (out.length)
            await actor.deleteEmbeddedDocuments?.("ActiveEffect", out);
        const since = actor.flags?.wildpath?.stableSince;
        if (!since)
            return false;
        await actor.setFlag("wildpath", "stableSince", { ...since, restHours: (Number(since.restHours) || 0) + hours });
        return recoverIfDue(actor);
    }
    /** World time moved on (the active GM): every stable creature that has waited long enough regains 1 health. */
    async function onWorldTime(now = worldTime()) {
        if (!isActiveGM())
            return;
        const waits = (stored) => Boolean(stored.flags?.wildpath?.stableSince);
        for (const actor of creaturesWithEffects(game, (delta, base) => waits(delta) || waits(base)))
            if (waits(actor))
                await recoverIfDue(actor, now);
    }
    /**
     * A condition's death (diesOfExhaustion). One an Action this client is committing gave (its write's `wildpath.byAction`)
     * waits for that Action's afterResolution, so it dies among its killed and nothing leaves mid-Action.
     */
    async function onEffectChanged(effect, options = null, userId = null) {
        // A Dead an undone Action had removed is back: so is what onDeadEnded took from its Combatants.
        if (isActiveGM() && (effect.system?.type === "dead") && options?.wildpath?.rollback)
            await markDefeated(effect.parent, true);
        if (!isActiveGM() || !diesOfExhaustion(effect))
            return;
        const actor = effect.parent;
        if ((options?.wildpath?.byAction === true) && (userId === game.user.id) && actor?.uuid) {
            exhaustedByAction.add(actor.uuid);
            return;
        }
        if (await apply(actor, { die: true }))
            await settle(actor);
    }
    /** A creature whose last Dead condition ends (a revival's Action, or the GM) is dead no longer: its death saves start over
     * and its Combatants fight on. */
    async function onDeadEnded(effect) {
        const actor = effect.parent;
        if (!isActiveGM() || (effect.system?.type !== "dead") || !actor?.effects || hasCondition(actor, "dead"))
            return;
        if (deathSavesOf(actor).failures >= 3)
            await actor.update({ "system.deathSaves": { ...RESET } });
        // Dead again meanwhile (its Action undone).
        if (!hasCondition(actor, "dead"))
            await markDefeated(actor, false);
    }
    /**
     * The creature a plan's target names: among the Actors its Action was planned on, else (a reaction's come without them)
     * its own Actor, or only its Token (an Opportunity Attack's).
     */
    async function targetActor(options, target, entry) {
        const planned = lookupActor(options?.targetActors, target, entry, { selectValue: value => value?.actor ?? value });
        if (planned)
            return planned;
        const ref = target.actorRef ?? target.tokenRef ?? target.uuid;
        const document = (ref ? await fromUuid(String(ref)) : null);
        return (document?.actor ?? document);
    }
    return { onDeadEnded, afterResolution, droppedBy, afterPlans, dropToZero, onTurnStart, onTurnEnd, onEffectChanged, die, endAreas, settleDeaths, restHours, onWorldTime };
}
