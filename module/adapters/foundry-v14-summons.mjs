import { sceneCollision } from "./foundry-v14-walls.mjs";
import { gmNotice } from "../helpers/gm-notice.mjs";
import { creatureFacts, isCreatureType } from "../helpers/creature-facts.mjs";
import { contentStampOf } from "../helpers/migrations.mjs";
import { foundryAreaTokens, foundryPointInRange } from "./foundry-v14-area-placement.mjs";
import { areaCovers } from "./foundry-v14-persistent-areas.mjs";
import { evaluateValueExpression, fillContextPaths } from "../helpers/value-expressions.mjs";
import { rollAmount } from "./foundry-digital-roll-provider.mjs";
import { resolveActorAttackStatistic } from "../helpers/combat-statistics.mjs";
import { controllerPaid, withGrantedCastingAbility } from "../helpers/action-definitions.mjs";
import { drawnChoiceValue } from "../helpers/action-configuration.mjs";
import { completedTargetRefs } from "../helpers/target-actor-refs.mjs";
import { summonerFromToken, summonerUuid } from "../helpers/related-creatures.mjs";
import { actionTags } from "../helpers/rule-elements.mjs";
import { effectEndings, effectGiverActor, effectsFrom, endsOn, itemEndings } from "../helpers/effect-sources.mjs";
import { parseEntityRef } from "../helpers/entity-refs.mjs";
import { tokenDistance } from "./foundry-v14-auras.mjs";
import { feetApart } from "../helpers/grid-footprints.mjs";
import { boxesOverlap, foundryTokenCreatureSize, tokenBox } from "./foundry-v14-tactical-grid-adapter.mjs";
import { steppedSize } from "./foundry-v14-token-size.mjs";
import { carriedClock, clockAfter, combatantOf, combatOf, combatStart, countingFight, creatureToken, deadCreature, joinedClock, liesOnCreature, planeOf, timeUp, movedPlace, turnPlace, worldTimeOf } from "./foundry-v14-creature-tokens.mjs";
const key = (offset) => `${offset.i},${offset.j}`;
const evaluate = evaluateValueExpression;
/** An expression at the spell's cast level: its `castLevel` put in, and each dice count worked out to a number. */
const atLevel = (expression, level) => fillContextPaths(expression, { castLevel: level });
const summonSpellLevel = (definition) => [definition?.summon?.spellLevel, definition?.metadata?.spellLevel].find(Number.isFinite);
/** The level a summon is cast at: its slot's, else the spell's own. */
const summonLevel = (definition, castingLevel) => Number(castingLevel ?? summonSpellLevel(definition)) || 0;
/**
 * How many creatures a configured summon brings: the creature's own count (`counts`, worked out at the cast level for its
 * caster: Animate Dead's slot, Animate Objects' spellcasting modifier), else `count`. `ref` is the creature's reference.
 */
export function summonedCount({ definition, ref, castingLevel, caster }) {
    const own = definition?.summon?.counts?.find(entry => entry.actorRef === ref)?.count;
    if (own == null)
        return Number(definition?.summon?.count) || 1;
    return Math.floor(Number((typeof own === "object") ? evaluate(atLevel(own, summonLevel(definition, castingLevel)), { actor: caster, actorSystem: caster.system }).value : own) || 0);
}
/**
 * An expression with a summoned spirit's numbers written in (`summon.level`: the level it was summoned at; `summon.mod`:
 * its summoner's spellcasting modifier), each dice count worked out; the same object when it has none.
 */
export function withSummonNumbers(expression, numbers) {
    return fillContextPaths(expression, { "summon.level": numbers.level, "summon.mod": numbers.mod });
}
/**
 * What a summon gains with the spell's level (2024 Summon spells, dnd5e's bonuses), at `level`: Hit Points and AC as
 * numbers, and rules for its damage, on attacks (`attackDamage`) and on everything else, saves (`saveDamage`): a
 * Modifier for a number, an ExtraDamage for dice; and for its healing (`healing`), a Modifier.
 */
export function summonBonusesAt(bonuses, level, context = {}) {
    // Its caster's own numbers too (`context`: a Steel Defender's Hit Points, Intelligence + 5 per artificer level).
    const number = (name) => (bonuses?.[name] ? evaluate(atLevel(bonuses[name], level), context).value ?? 0 : 0);
    const attack = { tagsAny: ["melee", "ranged"] };
    // A sum ("your spellcasting modifier + 2d12": Conjure Fey's) is its parts: the numbers worked out now with its caster's
    // own (never the summon's), as a Modifier; each dice part an ExtraDamage.
    const rules = ["attackDamage", "saveDamage"].flatMap((name) => {
        const expression = bonuses?.[name] ? atLevel(bonuses[name], level) : null;
        if (!expression)
            return [];
        const predicate = name === "attackDamage" ? attack : { not: attack };
        const parts = ((expression.type === "add") && Array.isArray(expression.terms) ? expression.terms : [expression]);
        let flat = 0;
        const rolled = [];
        for (const part of parts) {
            const value = (part.type === "dice") ? null : evaluate(part, context);
            if (value?.ok)
                flat += Number(value.value) || 0;
            else
                rolled.push(part);
        }
        return [...(flat ? [{ schemaVersion: 1, id: `summon-${name}`, type: "Modifier", predicate,
                    data: { domains: ["damage"], modifierType: "untyped", value: flat } }] : []),
            ...rolled.map((part, index) => ({ schemaVersion: 1, id: `summon-${name}${index ? `-${index}` : ""}${flat ? "-dice" : ""}`, type: "ExtraDamage",
                predicate, data: { domains: ["damage"], expression: part } }))];
    });
    // Its healing (`healing`: a Find Steed steed's Healing Touch heals the spell's level more), a Modifier on its healing.
    const healing = number("healing");
    if (healing)
        rules.push({ schemaVersion: 1, id: "summon-healing", type: "Modifier",
            data: { domains: ["healing"], modifierType: "untyped", value: healing } });
    return { hp: number("hp"), ac: number("ac"), rules };
}
/**
 * A summon whose attack bonus equals its caster's spell attack modifier (dnd5e `match.attacks`: a Steel Defender's Rend,
 * a 2024 summoning spell's spirit): each of its attacks gains a Modifier, on that Action only (an Action's own rules
 * apply to it alone), making up the difference between its bonus and its caster's (spellcasting modifier +
 * Proficiency Bonus), or `fixed` when given (`match.attacks` as a number: a spell gear holds, its storer's bonus).
 * Returns Item updates. shortcut: its damage's Proficiency Bonus stays its own.
 */
export function matchedAttacks(caster, summoned, { fixed } = {}) {
    if (!caster || !summoned)
        return [];
    const target = Number.isFinite(fixed) ? fixed : summonerAttackBonus(caster);
    const statistic = resolveActorAttackStatistic;
    return [...(summoned.items ?? [])].filter(item => item.system?.definition?.attack).flatMap(item => {
        const definition = item.system.definition;
        const value = target - (Number(statistic(summoned, definition.attack, { item, tags: definition.tags ?? [] })?.totalModifier) || 0);
        return value ? [{ _id: item.id, "system.ruleElements": [...(item.system.ruleElements ?? []),
                    { schemaVersion: 1, id: "summon-match-attack", type: "Modifier", data: { domains: ["attack"], modifierType: "untyped", value } }] }] : [];
    });
}
/**
 * A commanded summon (`summon.controllerCosts`: a Primal Companion beast, whose only action is Dodge unless its ranger
 * spends a Bonus Action): each of its Actions that costs its own Action also costs its controller `costs`, as a Steel
 * Defender's do (companions.md "Controller costs"). Its reactions, its movement and the common actions (Dodge) stay its
 * own. One already its controller's keeps its own terms. An attack its Multiattack also makes (`costs.anyOf`: its own
 * Action or the Multiattack's pool) loses its Action ways instead, so it is made only through the Multiattack, which its
 * controller pays for (a controller cost would be paid again for each attack). shortcut: its single attack with the Attack
 * action when commanded is its Multiattack's; upgrade if a controller cost can sit on one way. Returns Item updates.
 */
export function commandedActions(summoned, costs) {
    if (!summoned || !costs)
        return [];
    const spendsAction = (way) => way.some(cost => cost?.capability === "action");
    return [...(summoned.items ?? [])].flatMap((item) => {
        const definition = item.system?.definition;
        if ((item.type !== "action") || !definition || controllerPaid(definition))
            return [];
        const ways = definition.costs?.anyOf ?? [definition.costs?.allOf ?? []];
        const others = ways.filter(way => !spendsAction(way));
        if (others.length === ways.length)
            return [];
        if (others.length)
            return [{ _id: item.id, "system.definition": { ...definition, costs: { anyOf: others } } }];
        return [{ _id: item.id, "system.definition": { ...definition, controllerCosts: costs } }];
    });
}
/** Its summoner's spell attack modifier as `match.attacks` reads it: Proficiency Bonus + spellcasting modifier. */
export function summonerAttackBonus(caster) {
    const context = { actor: caster, actorSystem: caster.system };
    return (Number(evaluate({ type: "proficiency-bonus" }, context).value) || 0)
        + (Number(evaluate({ type: "spellcasting-modifier" }, context).value) || 0);
}
/** A copy of a definition with every save's DC (`save.dc`) and grapple escape DC (`escapeDC`) in it set to `dc`. */
function withSaveDC(node, dc) {
    if (Array.isArray(node))
        return node.map(entry => withSaveDC(entry, dc));
    if (!node || (typeof node !== "object"))
        return node;
    return Object.fromEntries(Object.entries(node).map(([name, value]) => [name,
        ((name === "save") && value && (typeof value === "object") && ("dc" in value))
            ? withSaveDC({ ...value, dc: { value: dc } }, dc)
            : ((name === "escapeDC") && (value !== "none")) ? dc : withSaveDC(value, dc)]));
}
/** A spell's own save DC, as the converter writes it: 8 + Proficiency Bonus + spellcasting modifier. */
const SPELL_SAVE_DC = { type: "add", terms: [{ type: "constant", value: 8 }, { type: "proficiency-bonus" }, { type: "spellcasting-modifier" }] };
/**
 * A summon whose save DCs are its caster's spell save DC (dnd5e `match.saves`: Arcane Hand's Grasping Hand, a Flaming
 * Sphere's Roll, a Draconic Spirit's Breath Weapon): every save DC and escape DC of its Actions and of its features'
 * Trigger Actions becomes that DC as it appears. It is read as the summoning Action (`item`, `tags`) reads its own: the
 * casting ability a granting feature gives it (withGrantedCastingAbility) and its caster's `dc.spell` statistic
 * (Innate Sorcery, a Robe of the Archmagi), so the creature's saves and its spell's own never differ; or `fixed` when
 * given (`match.saves` as a number: a spell gear holds, its storer's DC). Returns Item updates.
 */
export function matchedSaves(caster, summoned, { item = null, tags = [], fixed } = {}) {
    if (!caster || !summoned)
        return [];
    const dc = Number.isFinite(fixed) ? fixed : summonerSaveDC(caster, { item, tags });
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    return [...(summoned.items ?? [])].flatMap(item => {
        const definition = item.system?.definition;
        const filled = definition ? withSaveDC(definition, dc) : definition;
        const rules = item.system?.ruleElements ?? [];
        const triggers = rules.map(rule => ((rule?.type === "Trigger") ? withSaveDC(rule, dc) : rule));
        const update = { _id: item.id, ...(same(filled, definition) ? {} : { "system.definition": filled }),
            ...(same(triggers, rules) ? {} : { "system.ruleElements": triggers }) };
        return (Object.keys(update).length > 1) ? [update] : [];
    });
}
/** Its summoner's spell save DC for the summoning Action (`item`, `tags`), as `match.saves` reads it. */
export function summonerSaveDC(caster, { item = null, tags = [] } = {}) {
    const context = { actor: caster, actorSystem: caster.system };
    const expression = withGrantedCastingAbility({ tags, dc: SPELL_SAVE_DC }, item).dc;
    const statistic = caster.getStatistic;
    return (Number(evaluate(expression, context).value) || 0)
        + (Number(statistic?.call(caster, "dc.spell", { item, tags })?.totalModifier) || 0);
}
/**
 * The `count` nearest places around `start` where a summon fits, nearest first (a breadth-first search over the
 * grid's own adjacency, so it holds for square and hex grids alike). A place fits when every field of the
 * summon's `footprint` there is free, including of the summons placed before it, and it is `allowed` (seen).
 */
export function summonPlacements({ start, count, occupied, adjacent, footprint = offset => [offset], allowed = () => true, limit = 400 }) {
    const taken = new Set(occupied);
    const seen = new Set([key(start)]);
    const queue = [start];
    const free = [];
    const consider = (offset) => {
        const cells = footprint(offset).map(key);
        if (cells.some(cell => taken.has(cell)) || !allowed(offset))
            return;
        free.push(offset);
        for (const cell of cells)
            taken.add(cell);
    };
    if (count > 0)
        consider(start);
    while (queue.length && (free.length < count) && (seen.size < limit)) {
        const current = queue.shift();
        for (const next of adjacent(current)) {
            if (seen.has(key(next)))
                continue;
            seen.add(key(next));
            queue.push(next);
            consider(next);
            if (free.length >= count)
                break;
        }
    }
    return free;
}
/** Whether a summon's rounds have run out at this turn of `combat` and world time `now` (timeUp). One with none never leaves by time. */
export function summonExpired(flag, combat, now = worldTimeOf(globalThis.game)) {
    return Boolean(flag) && timeUp(flag, Number(flag.rounds), combat, now);
}
/** A turn of its own: a Trigger on its turn's start or end (a Faithful Hound's bite), not on another creature's (`around.on`). */
const OWN_TURN_EVENTS = new Set(["turn.started", "turn.ended"]);
/**
 * Whose combat turn a summon takes (Q32's scope): `summon.initiative` when the Action says ("summoner": a controlled mount
 * keeps its rider's turn; "own"; "none"), else its own when its creature acts, none when it never does (Mage Hand, Arcane
 * Eye, a sensor, an illusion). It acts with an Action it pays for itself (one its summoner pays, an Arcane Eye's Move, is
 * its summoner's), a Trigger on its own turn, or the Dodge a commanded one (`controllerCosts`: a Steel Defender) takes
 * unless told otherwise (the owner, 2026-12-06).
 */
export function summonInitiative(spec, creature) {
    if (["own", "summoner", "none"].includes(String(spec?.initiative)))
        return spec.initiative;
    const acts = Boolean(spec?.controllerCosts) || [...(creature?.items ?? [])].some(item => ((item.type === "action") && !controllerPaid(item.system?.definition))
        || (item.system?.ruleElements ?? []).some(rule => (rule?.type === "Trigger") && OWN_TURN_EVENTS.has(String(rule.data?.event))
            && !["others", "swallowed"].includes(String(rule.data?.around?.on))));
    return acts ? "own" : "none";
}
/** The flags a copy keeps: what it is (its source and conversion) and the level it was summoned at, which its rules read. */
const COPIED_FLAGS = ["source", "conversion", "summonLevel"];
/** Plain objects merged into `target`, key by key; anything else replaces. */
function mergeInto(target, changes) {
    for (const [name, value] of Object.entries(changes)) {
        const current = target[name];
        if (value && (typeof value === "object") && !Array.isArray(value) && current && (typeof current === "object") && !Array.isArray(current)) {
            mergeInto(current, value);
        }
        else
            target[name] = structuredClone(value);
    }
}
/**
 * The create data of a copy of a creature (`summon.copyTarget`: a Simulacrum), from `source`, its Actor's data as its
 * Token shows it (an unlinked Token's own): its statistics at this moment, gear included (Q137 (a)), as a new world
 * Actor no one but the GM owns yet. It is named after the Token (`name`, `img`: what the caster saw, so a disguised
 * creature's real name and art never reach the table) and loses what is not a statistic (Q137 (c)): its effects, the
 * Items a transformation gave it, its biography, its controllers, its turn's spending, death saves and temporary Hit
 * Points, and every WildPath flag but COPIED_FLAGS. Then `spec.system` is merged into its system data and `spec.rules`
 * become one feature named `label`. Its prototype Token is linked and carries `flag` (whose `of` marks a copy), so a
 * Token dragged from the sidebar is its summon too.
 */
export function copiedActorData(source, { name, img, label, flag, disposition, spec }) {
    const data = structuredClone(source);
    // A new Actor: Foundry gives it its own id and stats.
    delete data._id;
    delete data._stats;
    Object.assign(data, { name, ownership: { default: 0 }, folder: null, effects: [], ...(img ? { img } : {}) });
    const wildpath = (data.flags?.wildpath ?? {});
    data.flags = { ...(data.flags ?? {}), wildpath: Object.fromEntries(COPIED_FLAGS.filter(key => key in wildpath).map(key => [key, wildpath[key]])) };
    data.items = (data.items ?? []).filter(item => !item.flags?.wildpath?.transformedBy);
    const system = (data.system ??= {});
    const resources = (system.resources ?? {});
    for (const id of ["action", "bonus", "reaction", "movement"])
        if (resources[id])
            resources[id].spent = 0;
    if (resources.health)
        resources.health.temp = 0;
    Object.assign(system, { biography: "", companion: { kind: "summon", controllers: [] }, deathSaves: { successes: 0, failures: 0 },
        status: { ...(system.status ?? {}), turnsTaken: 0 } });
    if (spec.system)
        mergeInto(system, spec.system);
    if (spec.rules?.length)
        data.items.push({ type: "feature", name: label, img: "icons/svg/upgrade.svg",
            system: { active: true, ruleElements: structuredClone(spec.rules) } });
    const prototype = (data.prototypeToken ??= {});
    Object.assign(prototype, { name, actorLink: true, ...((disposition != null) ? { disposition } : {}),
        flags: { ...(prototype.flags ?? {}), wildpath: { ...(prototype.flags?.wildpath ?? {}), summon: flag,
                ...(spec.leavesAtDeath ? { leavesAtDeath: true } : {}) } } });
    if (img)
        prototype.texture = { ...(prototype.texture ?? {}), src: img };
    return data;
}
/**
 * Tells the summoner that a creature it summoned (`token`, its summon link) has `dropped` to 0 Hit Points or `left`:
 * `summon.ended` on the summoner, tagged as the summoning Action was, once per ending as the active GM alone dispatches.
 * Not awaited: its Trigger may ask its player something, and the drop or the leaving goes on meanwhile.
 */
export function summonEnded(token, reason, { game, logger = globalThis.console }) {
    const { wildpath, users, user } = game;
    if (!token?.actor || !user || (users?.activeGM?.id !== user.id))
        return;
    const summoner = summonerFromToken(token);
    if (!summoner || deadCreature(summoner))
        return;
    const flag = token.flags?.wildpath?.summon;
    void wildpath?.automation?.dispatch?.("summon.ended", { actor: summoner, token: creatureToken(summoner, game), tags: [...(flag?.tags ?? [])],
        // One that left has no Token to act on.
        targets: (reason === "dropped") ? [{ actorId: token.actor.id ?? null, tokenId: token.id ?? null }] : [],
        data: { reason, ...creatureFacts(token.actor, "target") } })
        ?.catch(error => logger.warn("Wild Path | A summoner's trigger failed", error));
}
/**
 * A copy's data filled from its own prepared statistics (`prepared`: an unsaved Actor built from `data`, with its rules):
 * its Hit Points at its maximum, and each stored pool of a family `pools` names (`spell-slot` holds spell-slot.1 and
 * spell-slot.pact) full or empty; every other pool keeps the original's value (Q137 (b)).
 */
export function filledCopyData(data, prepared, pools = {}) {
    const system = data.system;
    const max = prepared.system?.resources?.health?.max;
    if (system.resources?.health && Number.isFinite(max))
        system.resources.health.value = max;
    for (const pool of system.pools ?? []) {
        const family = Object.keys(pools).find(name => (pool.id === name) || pool.id.startsWith(`${name}.`));
        if (!family)
            continue;
        pool.value = (pools[family] === "full") ? (Number(prepared.system?.pools?.find(entry => entry.id === pool.id)?.max) || 0) : 0;
    }
    return data;
}
/**
 * Tells apart several Tokens made at once: Foundry numbers a copy ("Wolf (2)") by the Tokens already on the Scene, so all of
 * them got the same number. Each whose name is taken takes the next free one; a name without a number stays.
 */
function numberApart(data, tokens) {
    const taken = new Set([...tokens].map(token => token.name));
    for (const entry of data) {
        const [, name, number] = /^(.*) \((\d+)\)$/u.exec(String(entry.name ?? "")) ?? [];
        for (let next = Number(number); taken.has(entry.name) && next; next++)
            entry.name = `${name} (${next})`;
        taken.add(entry.name);
    }
    return data;
}
export function createFoundrySummons({ game, companions, fromUuid, logger = globalThis.console }) {
    const isActiveGM = () => game.users?.activeGM?.id === game.user.id;
    /** `<scene id>.<token id>` of the Tokens a `dismiss` is removing. */
    const leaving = new Set();
    /** Where a marker's summon is: `[Scene id, Token id]`. */
    const placeOf = (link, id) => {
        const [, sceneId = link.sceneId, , tokenId = id] = link.moved?.[id]?.split(".") ?? [];
        return [sceneId, tokenId];
    };
    /**
     * The Tokens of a concentration marker's summons, by the Scene each stands on now (a portal may have taken one elsewhere:
     * onTokenMoved). Never by id on any Scene: a duplicated Scene's copies keep their ids.
     */
    const standing = (link) => {
        const places = link.tokenIds.map(id => placeOf(link, id));
        return [...(game.scenes ?? [])].map(scene => ({ scene, ids: places.filter(([sceneId, id]) => (sceneId === scene.id) && scene.tokens.get(id))
                .map(([, id]) => id) })).filter(({ ids }) => ids.length);
    };
    /** A summon's Token taken to another Scene, where it is now `uuid`: its caster's concentration marker follows it. */
    async function onTokenMoved(token, uuid) {
        if (!isActiveGM() || !token.flags?.wildpath?.summon)
            return;
        const caster = await fromUuid(String(summonerUuid(token)));
        for (const effect of caster?.effects ?? []) {
            const link = effect.flags?.wildpath?.summonTokens;
            const id = link?.tokenIds.find(id => placeOf(link, id).join() === [token.parent?.id, token.id].join());
            if (id)
                await effect.update({ [`flags.wildpath.summonTokens.moved.${id}`]: uuid });
        }
    }
    /**
     * Summons leave the Scene, and every combat with them. A concentration summon's spell ends with its last creature: its
     * caster's marker naming none still on a Scene goes (dispelled, out of budget or rounds), so concentration ends too.
     */
    async function removeTokens(scene, tokenIds) {
        const casters = new Set(tokenIds.map(id => summonerUuid(scene.tokens.get(id))).filter(Boolean));
        for (const combat of game.combats ?? []) {
            const combatantIds = [...(combat.combatants ?? [])].filter(combatant => (combatant.sceneId === scene.id)
                && tokenIds.includes(combatant.tokenId ?? "")).map(combatant => combatant.id);
            if (combatantIds.length)
                await combat.deleteEmbeddedDocuments?.("Combatant", combatantIds);
        }
        await scene.deleteEmbeddedDocuments("Token", tokenIds);
        for (const uuid of casters)
            await endEmptySpells(String(uuid));
    }
    /** What endEmptySpells is still doing, by caster. */
    const emptying = new Map();
    /**
     * The concentration markers of `casterUuid` whose summons are all gone end. One call at a time for a caster: a dismissal
     * and the deletion hook of each of its Tokens all come here.
     */
    function endEmptySpells(casterUuid) {
        const end = async () => {
            const caster = await fromUuid(casterUuid);
            const ended = [...(caster?.effects ?? [])].filter(effect => {
                const link = effect.flags?.wildpath?.summonTokens;
                return link && !standing(link).length;
            }).map(effect => effect.id);
            if (ended.length)
                await caster?.deleteEmbeddedDocuments?.("ActiveEffect", ended);
        };
        const run = (emptying.get(casterUuid) ?? Promise.resolve()).catch(() => undefined).then(end);
        emptying.set(casterUuid, run);
        return run;
    }
    /**
     * Summons dismissed (`removeTokens`); a copy's (its flag's `of`) whole creature with them (`dismissCopy`), so every
     * ending (its limit, its death, Dispel Magic, rounds, concentration) destroys it. Tokens already gone are skipped (a
     * copy's other Tokens, which its first one's dismissal took).
     */
    async function dismiss(scene, tokenIds) {
        // A Token already leaving is the outer call's: a dismissal trigger can end its caster's concentration (or kill a
        // sibling), which calls here again while the trigger still runs; it neither raises twice nor removes it early.
        const mine = [...new Set(tokenIds)].filter(id => !leaving.has(`${scene.id}.${id}`));
        for (const id of mine)
            leaving.add(`${scene.id}.${id}`);
        try {
            // What each does as it leaves (a spirit's Death Throes "or the spell ends"): its automatic triggers on
            // `creature.dismissed`, while its Token still stands. Not a dead one's: it already had `creature.died`, so a
            // burst on both runs once. A failing trigger never stops the dismissal.
            for (const id of mine) {
                const token = scene.tokens.get(id);
                if (!token?.actor || deadCreature(token.actor))
                    continue;
                try {
                    await game.wildpath?.automation?.dispatch?.("creature.dismissed", { actor: token.actor, token });
                }
                catch (error) {
                    logger.warn("Wild Path | A dismissal trigger failed", error);
                }
            }
            // Read after the triggers, which may have removed a Token (a burst killing a sibling, a GM deleting one).
            const present = mine.filter(id => scene.tokens.get(id));
            const copies = new Set(present.map(id => scene.tokens.get(id)).filter(token => token?.flags?.wildpath?.summon?.of)
                .map(token => String(token?.actorId ?? "")).filter(Boolean));
            if (present.length)
                await removeTokens(scene, present);
            for (const actorId of copies)
                await dismissCopy(actorId);
        }
        finally {
            for (const id of mine)
                leaving.delete(`${scene.id}.${id}`);
        }
    }
    /**
     * A copy ends (a Simulacrum's world Actor): its Tokens on every Scene, then its Actor, so none is left standing for
     * nothing. A copy's Token the GM deletes by hand never comes here, so moving it between Scenes keeps the copy. Only
     * the system's own copy (isCopy): a GM's Duplicate of it keeps its Actor and its other Tokens.
     */
    async function dismissCopy(actorId) {
        const actor = [...(game.actors ?? [])].find(actor => actor.id === actorId);
        if (!isCopy(actor))
            return;
        for (const scene of game.scenes ?? []) {
            const ids = [...scene.tokens].filter(token => token.actorId === actorId).map(token => token.id);
            if (ids.length)
                await removeTokens(scene, ids);
        }
        await actor?.delete?.();
    }
    /** Its whole cast leaves (its spell ended: Conjure Animals' eight wolves for one dispelled): the Tokens one use made. */
    async function dismissCast(scene, tokenIds) {
        const casts = tokenIds.map(id => scene.tokens.get(id)?.flags?.wildpath?.summon).filter((flag) => !!flag);
        const sameCast = (flag) => !!flag && casts.some(cast => (cast.at != null) && (cast.at === flag.at)
            && (cast.casterUuid === flag.casterUuid) && ((cast.actionId ?? null) === (flag.actionId ?? null)));
        const cast = [...scene.tokens].filter(token => sameCast(token.flags?.wildpath?.summon)).map(token => token.id);
        await spellEnds(scene, [...new Set([...tokenIds, ...cast])]);
    }
    /**
     * Their spell ended (its time up, Dispel Magic, a hurt steed): they leave, but one that `fades` stays that many rounds
     * first, which everyone is told. A dead one leaves at once, and so does any outside a fight: its own, the one counting it
     * or the tracker's, but never one on another Scene.
     */
    async function spellEnds(scene, tokenIds) {
        const leaving = [];
        for (const id of tokenIds) {
            const token = scene.tokens.get(id);
            const fades = Number(token?.flags?.wildpath?.summon?.fades) || 0;
            const combat = token ? [combatOf(token, game), countingFight(token.flags?.wildpath?.summon ?? {}, game), game.combat]
                .find(fight => fight?.started && [...(fight.combatants ?? [])].some(combatant => combatant.sceneId === scene.id)) : null;
            if (!token?.update || !(fades > 0) || !combat || deadCreature(token.actor)) {
                leaving.push(id);
                continue;
            }
            await token.update({ "flags.wildpath.summon.rounds": fades, "flags.wildpath.summon.createdAt": combatStart(combat),
                "flags.wildpath.summon.lasted": { at: worldTimeOf(game), seconds: 0 },
                "flags.wildpath.summon.endsWhen": null, "flags.wildpath.summon.fades": null });
            const { ChatMessage, foundry } = globalThis;
            if (foundry && !token.hidden)
                await ChatMessage?.create({ speaker: ChatMessage.getSpeaker({ token }),
                    content: `<p>${foundry.utils.escapeHTML(game.i18n?.format("WILDPATH.SUMMON.Fades", { name: token.name ?? "", rounds: String(fades) }) ?? "")}</p>` });
        }
        if (leaving.length)
            await dismiss(scene, leaving);
    }
    /** The summons an Action (its `tags`) damaged whose spell ends by it (`damaged`: a Phantom Steed); `targets`: damagedTargetsOf. */
    async function onDamaged(targets, tags) {
        if (!targets.length || !isActiveGM())
            return;
        const documents = await Promise.all(targets.map(target => fromUuid(String(target.uuid ?? target.actorRef ?? ""))));
        const hurt = new Set(documents.map(document => document?.actor?.uuid ?? document?.uuid).filter(Boolean));
        for (const scene of game.scenes ?? []) {
            const ended = [...scene.tokens].filter(token => hurt.has(token.actor?.uuid) && endsOn(token.flags?.wildpath?.summon, "damaged", tags)).map(token => token.id);
            if (ended.length)
                await spellEnds(scene, ended);
        }
    }
    /**
     * The system's own import of a compendium summon: its `summonImport` names its own id. A copy of it (the sidebar's
     * Duplicate, or `Actor.create(import.toObject())`) carries both flags under a new id, so it is the GM's Actor, never
     * reused or deleted. Imports made before `summonImport` existed are left alone too; the next summon imports afresh.
     */
    const isImport = (actor) => Boolean(actor?.id) && (actor?.flags?.wildpath?.summonImport === actor?.id);
    /**
     * The system's own copy (copyActor): its `summonCopy` names its own id, as an import's does, so only it is ever deleted.
     * A Duplicate of it is the GM's Actor (its Tokens are dismissed, never it), as is a copy made before the mark.
     */
    const isCopy = (actor) => Boolean(actor?.id) && (actor?.flags?.wildpath?.summonCopy === actor?.id);
    /**
     * A summon from a compendium is imported into the world while it is out, so its Tokens have an Actor to stand for. One
     * from before the converted content changed (`summonStamp`) stands only for the Tokens it has: its creature's statistics
     * may be new. One a GM gave a Player is reused as it is.
     */
    async function worldActor(source) {
        if (!source.pack)
            return source;
        const stamp = contentStampOf(game);
        // One being deleted is still in game.actors until the server answers: never reuse it.
        const existing = [...(game.actors ?? [])].find(actor => isImport(actor) && (actor.flags?.wildpath?.summonSource === source.uuid)
            && !removing.has(actor.id ?? "") && ((actor.flags?.wildpath?.summonStamp === stamp) || shared(actor.ownership)));
        if (existing)
            return existing;
        const { CONFIG, foundry } = globalThis;
        const data = source.toObject();
        // The id is chosen here (keepId) so the import is created already naming itself.
        const id = foundry?.utils?.randomID();
        if (!id)
            return null;
        return CONFIG?.Actor?.documentClass?.create({ ...data, _id: id,
            flags: { ...(data.flags ?? {}), wildpath: { summonSource: source.uuid, summonImport: id, summonStamp: stamp } } }, { keepId: true }) ?? null;
    }
    /**
     * A copy of a target Token's creature (copiedActorData), named "{its Token's name} ({the Action})". It is built in memory
     * first (an unsaved Foundry Actor is prepared as it is made), so it is created once, already at its own maxima: its
     * Hit Points after its rules (a Simulacrum's halving) and the pools `copyTarget.pools` fills; with its id chosen here
     * (keepId), so it is created already naming itself (isCopy). `copyTarget.hitPoints` and `temporaryHitPoints`, worked out
     * by `amountOf`, replace its own: its base makes up the difference to the maximum its other parts give.
     * shortcut: a rule multiplying its Hit Point maximum still multiplies that; give one or the other.
     */
    async function copyActor(token, flag, { spec, disposition, label, amountOf }) {
        const ActorClass = globalThis.CONFIG.Actor.documentClass;
        const name = game.i18n?.format("WILDPATH.SUMMON.CopyName", { name: token.name ?? "", action: label }) ?? String(token.name ?? "");
        const data = copiedActorData(token.actor.toObject(), { name, img: token.texture?.src, label, flag, disposition, spec });
        const { pools, hitPoints, temporaryHitPoints } = (typeof spec.copyTarget === "object") ? spec.copyTarget : {};
        const id = globalThis.foundry?.utils?.randomID();
        if (!id)
            throw new Error("Wild Path | a copy needs foundry.utils.randomID for its own id.");
        data._id = id;
        data.flags.wildpath.summonCopy = id;
        let prepared = new ActorClass(data);
        const health = data.system.resources?.health;
        if (health && (hitPoints != null)) {
            health.base = (Number(health.base) || 0) + Math.max(amountOf(hitPoints), 1) - (Number(prepared.system?.resources?.health?.max) || 0);
            prepared = new ActorClass(data);
        }
        if (health && (temporaryHitPoints != null))
            health.temp = Math.max(amountOf(temporaryHitPoints), 0);
        return ActorClass.create(filledCopyData(data, prepared, pools), { keepId: true });
    }
    /** Whether someone other than a GM has `ownership` of a document. */
    const shared = (ownership = {}) => Object.entries(ownership)
        .some(([id, level]) => (Number(level) > 0) && ((id === "default") || !game.users?.get?.(id)?.isGM));
    // Summons being placed on this client: an import is never removed from under one.
    let placing = 0;
    const waiting = new Set();
    const removing = new Set();
    /**
     * The world import of a compendium summon (`isImport`) that nothing stands for any more: no Token
     * of it on any Scene and no summon being placed. One a GM gave a Player (or everyone) by hand stays. The next summon
     * imports its creature again. Active GM only; a failure is told to the GM, never thrown into the Action.
     */
    async function removeUnusedImport(actorId) {
        if (!isActiveGM())
            return;
        if (placing)
            return void waiting.add(actorId);
        const standing = new Set([...(game.scenes ?? [])].flatMap(scene => [...scene.tokens].map(token => token.actorId)));
        const actor = [...(game.actors ?? [])].find(actor => actor.id === actorId);
        if (!actor || !isImport(actor) || standing.has(actorId) || removing.has(actorId) || shared(actor.ownership))
            return;
        removing.add(actorId);
        try {
            await actor.delete?.();
        }
        catch (error) {
            gmNotice("WILDPATH.NOTICE.StepFailed", { step: game.i18n?.format("WILDPATH.NOTICE.Step.RemoveSummonImport", {})
                    ?? "RemoveSummonImport" }, error, { logger });
        }
        finally {
            removing.delete(actorId);
        }
    }
    /** A placing has ended: the imports whose last Token went meanwhile (an older summon's) go too. */
    async function placed(...used) {
        placing -= 1;
        if (placing)
            return void used.forEach(id => id && waiting.add(id));
        const ids = new Set([...used, ...waiting]);
        waiting.clear();
        for (const id of ids)
            if (id)
                await removeUnusedImport(id);
    }
    /** Summons come; then this one's import goes when none was placed from it. */
    async function afterResolution(event) {
        const used = {};
        placing += 1;
        try {
            return await summon(event, used);
        }
        finally {
            await placed(used.actorId);
        }
    }
    /**
     * The rounds a summon stays, a ValueExpression of them (`rounds: {type: "dice", number: 1, faces: 4}`), worked out once for
     * all it brings with its caster and the level it was cast at, its dice by the dice policy. One that can't be read, or whose
     * roll is closed, is told to the GM, and they stay until dismissed, as a lasting area's does (workDuration). The Action's own card, posted by
     * now, gets the number, so whoever may read that card knows it.
     */
    async function workRounds(expression, caster, level, name, resolutionId) {
        const context = { actor: caster, actorSystem: caster.system, castLevel: level };
        const rolled = await rollAmount(expression, context, game.i18n?.format("WILDPATH.ROLL.SummonRounds", { label: name }) ?? name, { game });
        if ((rolled?.total ?? 0) > 0) {
            const card = [...(game.messages ?? [])].reverse().find(message => resolutionId && (message.flags?.wildpath?.resolutionId === resolutionId));
            const line = `<p class="card-rounds">${game.i18n?.format("WILDPATH.SUMMON.Rounds", { rounds: String(rolled.total) }) ?? ""}</p>`;
            await card?.update({ content: String(card.content ?? "").replace(/<\/div>\s*$/u, `${line}</div>`) });
            return rolled.total;
        }
        gmNotice("WILDPATH.NOTICE.SummonRoundsUnread", { name }, expression, { logger });
        return null;
    }
    async function summon({ options, state, killed: killedRefs = [] }, used = {}) {
        const definition = state?.actionDefinition;
        const spec = definition?.summon;
        const caster = options?.actor;
        if (!spec || !caster || !isActiveGM())
            return [];
        const casterToken = await fromUuid(String(state?.source?.tokenRef ?? ""));
        const scene = casterToken?.parent ?? null;
        if (!casterToken || !scene) {
            gmNotice("WILDPATH.NOTICE.SummonNoToken", {}, undefined, { logger });
            return [];
        }
        // `fromKilled` (Finger of Death's Zombie): each target of a listed creature type this Action killed (`killed`, the
        // dying adapter's: a corpse hit again, even one healed since, is not killed twice) rises as the summon, in its corpse's space.
        // shortcut: it rises at once, not "at the start of your next turn", upgrade with a turn-start trigger if the delay matters.
        const typed = (token) => Boolean(token?.actor
            && (spec.fromKilled?.types ?? []).some(type => isCreatureType(token.actor, type)));
        const slain = !spec.fromKilled ? null : [...new Set((state?.mutationPlans ?? [])
                .map(entry => String(entry.target?.tokenId ?? "")))].map(id => scene.tokens.get(id))
            .filter(token => typed(token) && killedRefs.includes(String(token.actor.uuid)));
        // `inArea` (a Death Tyrant's cone): every corpse of those types its area covers rises too, dead before it or by it.
        // A corpse risen once by any fromKilled (`risen` on its Token, set below; its Token stays) never rises again.
        const reached = (spec.fromKilled?.inArea && (options?.areaFootprints?.sceneId === scene.id)) ? options.areaFootprints.footprints
            .flatMap(footprint => foundryAreaTokens({ sourceToken: casterToken, footprint }))
            .filter(token => typed(token) && deadCreature(token.actor)) : [];
        const killed = slain && [...new Set([...slain, ...reached])].filter(token => !token.flags?.wildpath?.risen);
        if (killed && !killed.length)
            return [];
        // `copyTarget` (a Simulacrum): its target's creature, on its caster's Scene, copied into a world Actor of its own as it is placed.
        // shortcut: only the first target is copied; upgrade with a footprint per copy when an Action copies several creatures.
        const copied = !spec.copyTarget ? null : completedTargetRefs(state)
            .map(target => scene.tokens.get(String(target?.tokenId ?? ""))).find(token => token?.actor?.uuid) ?? null;
        if (spec.copyTarget && !copied) {
            gmNotice("WILDPATH.NOTICE.SummonNoTarget", { name: definition?.label ?? "" }, undefined, { logger });
            return [];
        }
        const choices = state?.configuration?.choices;
        const chosen = !spec.choiceId ? null : Array.isArray(choices) ? choices.find(entry => entry?.id === spec.choiceId) : null;
        const ref = String(spec.actorRef ?? chosen?.value ?? chosen?.optionId ?? drawnChoiceValue(state, spec.choiceId) ?? "");
        const source = (copied?.actor ?? await fromUuid(ref));
        // A copy's size and turn are read from its original; the copy itself is made once the old ones (`limit`) are gone.
        const base = (copied || !source) ? source : await worldActor(source);
        if (!base) {
            gmNotice("WILDPATH.NOTICE.SummonMissing", {}, spec, { logger });
            return [];
        }
        if (base.id && !copied)
            used.actorId = base.id;
        // A corpse it rises from is no obstacle, nor a creature on another plane than the summon's (planeOf; a copy has no
        // statuses), nor a hold's body (liesOnCreature).
        // Nor the creature it takes the place of (`replacesSource`: an ooze that splits).
        const inTheWay = [...scene.tokens].filter(token => !killed?.includes(token) && !(spec.replacesSource && (token.id === casterToken.id)) && !liesOnCreature(token) && (planeOf(token.actor) === planeOf(copied ? null : base)));
        const occupied = new Set(inTheWay.flatMap(token => (token.getOccupiedGridSpaceOffsets?.() ?? []).map(key)));
        const start = scene.grid.getOffset({ x: casterToken.x, y: casterToken.y });
        // The summon's own size and shape on this Scene's grid, and (2024) a space its caster can see.
        // One that takes its source's place may be so many sizes from it (`sizeSteps`), a Small one told by its Token's flag.
        const steps = (typeof spec.replacesSource === "object") ? Number(spec.replacesSource.sizeSteps) || 0 : 0;
        const sized = steps ? steppedSize(foundryTokenCreatureSize(casterToken), steps) : null;
        const squares = sized ? { width: sized.squares, height: sized.squares } : {};
        // Its source under a change of size (Reduce), which they carry too: their own size is a step from its own.
        const sourceSize = steps ? casterToken.flags?.wildpath?.ownSize : null;
        const ownSized = sourceSize ? steppedSize(foundryTokenCreatureSize({ ...sourceSize, flags: { wildpath: { size: sourceSize.size } } }), steps) : null;
        const shape = await base.getTokenDocument({ actorLink: false, ...squares }, { parent: scene });
        const footprint = (offset) => {
            const cells = shape.getOccupiedGridSpaceOffsets?.(scene.grid.getTopLeftPoint(offset)) ?? [];
            return cells.length ? cells : [offset];
        };
        // The summon's centre and each of its fields must be in its caster's sight, so it never straddles a wall.
        // Walls count on any Scene, viewed or not (foundry-v14-walls.mts), seen from the caster's centre.
        const collision = sceneCollision(scene, { token: casterToken });
        const eye = { x: (Number(casterToken.x) || 0) + (((Number(casterToken.width) || 1) * (scene.grid.sizeX ?? 0)) / 2),
            y: (Number(casterToken.y) || 0) + (((Number(casterToken.height) || 1) * (scene.grid.sizeY ?? 0)) / 2) };
        const seen = (point) => !collision(eye, point, { type: "sight" });
        const centre = (offset) => {
            const { x, y } = scene.grid.getTopLeftPoint(offset);
            return { x: x + (((shape.width ?? 1) * (scene.grid.sizeX ?? 0)) / 2), y: y + (((shape.height ?? 1) * (scene.grid.sizeY ?? 0)) / 2) };
        };
        // Without a grid an offset is its top-left pixel and it fills no fields: its box stands for them.
        const gridless = scene.grid.isGridless === true;
        const half = centre({ i: 0, j: 0 });
        const boxes = inTheWay.map(token => tokenBox(token));
        const boxAt = (offset) => tokenBox(shape, scene.grid.getTopLeftPoint(offset));
        const free = (offset) => { const own = gridless ? boxAt(offset) : null; return !boxes.some(box => boxesOverlap(own, box)); };
        // The points of it its caster must see besides its centre: each field's, or without a grid halfway to each corner of its box.
        const parts = (offset) => {
            if (!gridless)
                return footprint(offset).map(cell => scene.grid.getCenterPoint?.(cell) ?? scene.grid.getTopLeftPoint(cell));
            const { x, y } = centre(offset);
            return [-0.5, 0.5].flatMap(across => [-0.5, 0.5].map(down => ({ x: x + (across * half.x), y: y + (down * half.y) })));
        };
        // The places right around one; without a grid, its own width away.
        const adjacent = (offset) => !gridless ? scene.grid.getAdjacentOffsets(offset) : [-1, 0, 1].flatMap(down => [-1, 0, 1]
            .map(across => ({ i: offset.i + (down * Math.ceil(half.y * 2)), j: offset.j + (across * Math.ceil(half.x * 2)) })))
            .filter(next => (next.i !== offset.i) || (next.j !== offset.j));
        // 2024: on the Scene, within the Action's range, and seen by the caster.
        const onScene = (offset) => { const { x, y } = centre(offset); return scene.dimensions?.sceneRect?.contains(x, y) ?? true; };
        // One that takes its source's place stands in or right beside its space.
        const beside = spec.replacesSource ? new Set((casterToken.getOccupiedGridSpaceOffsets?.() ?? [start])
            .flatMap(cell => [cell, ...scene.grid.getAdjacentOffsets(cell)]).map(key)) : null;
        const isBeside = (offset) => {
            if (!gridless)
                return footprint(offset).some(cell => beside.has(key(cell)));
            const [from, to] = [tokenBox(casterToken), boxAt(offset)];
            // Seen from above: it takes its source's height as it is placed.
            return Boolean(from && to) && (feetApart({ box: from.slice(0, 2) }, { box: to.slice(0, 2) }, 5) === 0);
        };
        const allowed = (offset) => onScene(offset) && (!beside || isBeside(offset)) && foundryPointInRange({ definition: definition ?? {}, sourceToken: casterToken,
            point: centre(offset) }) && [centre(offset), ...parts(offset)].every(seen);
        // Below 1, nothing comes. Its level is what it gains with the spell's level too.
        const castingLevel = state?.configuration?.castingLevel;
        const spellLevel = summonSpellLevel(definition);
        const level = summonLevel(definition, castingLevel);
        const counted = killed ? killed.length : summonedCount({ definition, ref, castingLevel, caster });
        if (counted < 1) {
            gmNotice("WILDPATH.NOTICE.SummonNone", { name: definition?.label ?? "" }, undefined, { logger });
            return [];
        }
        const count = Math.min(counted, 20);
        const taken = new Set(occupied);
        const place = (from, wanted) => {
            // A risen corpse stands where it lies, whatever the caster's range or sight.
            const found = summonPlacements({ start: from, count: wanted, occupied: taken, footprint, adjacent,
                allowed: offset => free(offset) && (killed ? onScene : allowed)(offset) });
            for (const offset of found) {
                for (const cell of footprint(offset))
                    taken.add(key(cell));
                boxes.push(boxAt(offset));
            }
            return found;
        };
        // Each clicked point (or corpse) is where one creature appears, or the nearest allowed place to it; the rest go near the caster.
        const points = killed ? killed.map(token => ({ x: token.x, y: token.y })) : (options?.summonPoints ?? []);
        // A click is where its centre goes; without a grid nothing snaps it there.
        const offsetAt = (point) => scene.grid.getOffset((gridless && !killed)
            ? { x: Math.round(point.x - half.x), y: Math.round(point.y - half.y) } : point);
        const offsets = points.slice(0, count).flatMap(point => place(offsetAt(point), 1));
        offsets.push(...place(start, count - offsets.length));
        // With no room for all of them, the rest share their source's space (the owner, Q162).
        if (spec.replacesSource)
            while (offsets.length < count)
                offsets.push(start);
        if (offsets.length < count)
            gmNotice("WILDPATH.NOTICE.SummonNoRoom", { name: definition?.label ?? "", placed: String(offsets.length),
                count: String(count) }, undefined, { logger });
        if (!offsets.length)
            return [];
        // Its caster's combat, not the one the GM's tracker shows: its rounds pass, and the summons join, there.
        // shortcut: a caster that is no Combatant counts rounds in the tracker's combat; upgrade with the turn-clock question.
        const combat = combatOf(casterToken, game) ?? game.combat ?? null;
        const actionId = definition?.id ?? null;
        // A lasting spell's creature is that spell, which Dispel Magic ends by the level it was cast at (a cantrip's, Mage
        // Hand, at 0); an instantaneous one's (Find Familiar, Animate Dead) is not, nor a feature's. `dispellable` says so
        // instead (plan S7): true for one lasting until dispelled (a Simulacrum), false for one no Dispel ends.
        const dispellable = (spellLevel !== undefined) && (spec.dispellable ?? Boolean(spec.rounds || spec.concentration));
        const rounds = (spec.rounds && (typeof spec.rounds === "object")) ? await workRounds(spec.rounds, caster, level, definition?.label ?? "", state?.id)
            : Number(spec.rounds) || null;
        // A fight not begun yet counts nothing: it takes the summon up at its first turn (joinedClock).
        const summon = { casterUuid: caster.uuid, kind: "summon", rounds,
            createdAt: combat?.round ? combatStart(combat) : null, ...(rounds ? { lasted: { at: worldTimeOf(game), seconds: 0 } } : {}), actionId,
            tags: actionTags(definition), at: Date.now(), ...(dispellable ? { castLevel: Number(castingLevel ?? spellLevel) } : {}),
            ...(spec.endsWhen ? { endsWhen: spec.endsWhen, ...(spec.metadata?.fromItem ? { metadata: { fromItem: spec.metadata.fromItem } } : {}) } : {}),
            ...(spec.fades ? { fades: spec.fades } : {}),
            ...(spec.endsWithSummoner ? { endsWithSummoner: true } : {}), ...(source?.pack ? { sourceUuid: source.uuid } : {}) };
        // At most `limit` of its caster's from this Action (a Steel Defender, two Eldritch Cannons): the oldest go first.
        const limit = (spec.limit && (typeof spec.limit === "object")) ? Number(evaluate(spec.limit, { actor: caster, actorSystem: caster.system }).value)
            : Number(spec.limit);
        if (limit > 0)
            await dismissPastLimit(caster.uuid, actionId, Math.max(limit - count, 0));
        const disposition = spec.uncontrolled ? null : (casterToken.disposition ?? 0);
        // What takes its source's place is no summon of it: it is whatever its source was, its own summoner's or nobody's.
        const flag = copied ? { ...summon, of: copied.actor.uuid } : spec.replacesSource ? casterToken.flags?.wildpath?.summon : summon;
        // Each copy is an Actor of its own.
        const creatures = [];
        const amountOf = (expression) => Math.floor(Number(evaluate(atLevel(expression, level), { actor: caster, actorSystem: caster.system }).value) || 0);
        const leashed = effectEndings({ endsWhen: spec.endsWhen }).some((ending) => ending.when === "placeFar");
        let tokens;
        try {
            for (const _offset of copied ? offsets : [])
                creatures.push(await copyActor(copied, flag, { spec, disposition, label: definition?.label ?? base.name ?? "", amountOf }));
            // `leavesAtDeath`: the dying adapter's settle dismisses it once it dies (dying-and-death.md).
            const data = await Promise.all(offsets.map(async (offset, index) => (await (creatures[index] ?? base).getTokenDocument({ ...scene.grid.getTopLeftPoint(offset),
                actorLink: Boolean(copied), ...((disposition === null) ? {} : { disposition }),
                ...squares, ...(spec.replacesSource ? { hidden: casterToken.hidden ?? false, elevation: Number(casterToken.elevation) || 0,
                    ...(casterToken.level ? { level: casterToken.level } : {}) } : {}),
                flags: { wildpath: { ...(flag ? { summon: leashed ? { ...flag, placed: { ...scene.grid.getTopLeftPoint(offset), elevation: spec.replacesSource ? Number(casterToken.elevation) || 0 : 0 } } : flag } : {}), ...(sized ? { size: sized.size } : {}),
                        ...(ownSized ? { ownSize: { width: ownSized.squares, height: ownSized.squares, size: ownSized.size } } : {}), ...(spec.replacesSource ? { replaced: true } : {}), ...(spec.leavesAtDeath ? { leavesAtDeath: true } : {}) } } }, { parent: scene })).toObject()));
            const { appendNumber } = (base.prototypeToken ?? {});
            tokens = await scene.createEmbeddedDocuments("Token", (appendNumber && !copied) ? numberApart(data, scene.tokens) : data);
        }
        catch (error) {
            // A copy whose Token was never placed is no one's: its Actor goes too, as nothing else would ever remove it.
            for (const creature of creatures)
                await creature.delete?.();
            throw error;
        }
        // Each summon is its caster's: every Player who owns the caster commands it. One `uncontrolled` (Pipes of the Sewers'
        // called swarms) is no one's: its own disposition and no controller, the GM's to run until something takes control.
        // One in its source's place has its source's controllers.
        const kept = spec.replacesSource ? casterToken.actor?.system?.companion : null;
        const control = spec.replacesSource ? (kept?.controllers?.length ? { controllers: kept.controllers, kind: kept.kind ?? "companion" } : null)
            : spec.uncontrolled ? null : { controllers: [caster.uuid], kind: "summon" };
        if (control)
            for (const token of tokens)
                if (token.actor)
                    await companions.setControllers(token.actor, control);
        // What it gains: a spell's by its level, a feature's by its caster (an artificer's level and Intelligence). A copy gains
        // nothing here and keeps its own summonLevel (a copied Giant Insect's), its changes being its rules and system data.
        // `rules` are what its summoning gives it whatever the level (a flying steed's Fly Speed, a Horn of Valhalla's Immunities).
        const given = spec.rules ?? [];
        if (!copied && (spec.bonuses || given.length || spec.match?.attacks || spec.match?.saves))
            for (const token of tokens) {
                // `summon.hp`: the creature's own Hit Points, so a bonus can set them outright (Split: half its caster's, as
                // "-summon.hp + floor(its caster's / 2)").
                if (spec.bonuses || given.length) {
                    const bonuses = summonBonusesAt(spec.bonuses, level, { actor: caster, actorSystem: caster.system,
                        summon: { hp: Number(token.actor?.system?.resources?.health?.value) || 0 } });
                    await applySummonBonuses(token, { ...bonuses, rules: [...bonuses.rules, ...given] }, (spec.bonuses ? game.i18n?.format("WILDPATH.SUMMON.Level", { level: String(level) }) : definition?.label) ?? `Level ${level}`);
                }
                // One after the other: an attack with a save is updated by both, the second reading the first's result.
                // A number is its caster's own, fixed when the spell was stored (a spell gear holds: its storer's).
                for (const [match, own] of [[spec.match?.attacks && matchedAttacks, spec.match?.attacks], [spec.match?.saves && matchedSaves, spec.match?.saves]]) {
                    const matched = match ? match(caster, token.actor, { item: options?.action ?? null, tags: definition?.tags ?? [], ...((typeof own === "number") ? { fixed: own } : {}) }) : [];
                    if (matched.length)
                        await token.actor.updateEmbeddedDocuments("Item", matched);
                }
            }
        // A commanded creature: what costs it its Action also costs its controller (`controllerCosts`).
        if (!copied && spec.controllerCosts)
            for (const token of tokens) {
                const commanded = commandedActions(token.actor, spec.controllerCosts);
                if (commanded.length)
                    await token.actor.updateEmbeddedDocuments("Item", commanded);
            }
        // The kind of its stat block chosen as it is cast (`variantChoiceId`: a Giant Insect's spider), which its rows for one
        // kind only require (variants.mjs).
        const variantChoice = (!copied && spec.variantChoiceId && Array.isArray(choices))
            ? choices.find(entry => entry?.id === spec.variantChoiceId) : null;
        const variant = String(variantChoice?.value ?? variantChoice?.optionId ?? "");
        if (variant)
            for (const token of tokens)
                await token.actor?.setFlag?.("wildpath", "variant", variant);
        // The level it was summoned at, which a spirit's own rules read (its Multiattack: half this spell's level), and its
        // Actions' damage with that level and its summoner's spellcasting modifier written in (withSummonNumbers).
        // `match.modifier`: the modifier fixed when the spell was stored (a spell gear holds: its storer's).
        const mod = Number.isFinite(spec.match?.modifier) ? spec.match.modifier
            : Number(evaluate({ type: "spellcasting-modifier" }, { actor: caster, actorSystem: caster.system }).value) || 0;
        if (level && !copied)
            for (const token of tokens) {
                await token.actor?.setFlag?.("wildpath", "summonLevel", level);
                const items = [...(token.actor?.items ?? [])];
                const updates = items.filter(item => item.type === "action").flatMap(item => {
                    const definition = item.system?.definition;
                    const filled = withSummonNumbers(definition, { level, mod });
                    return (filled !== definition) ? [{ _id: item.id, "system.definition": filled }] : [];
                });
                if (updates.length)
                    await token.actor.updateEmbeddedDocuments("Item", updates);
                await token.actor?.syncItemRecords?.();
            }
        const cast = state?.input?.concentrationCast;
        if (spec.concentration)
            await caster.createEmbeddedDocuments?.("ActiveEffect", [{ type: "effect", system: {},
                    name: game.i18n?.format("WILDPATH.AREA.Concentrating", { area: definition?.label ?? base.name ?? "" }) ?? "",
                    flags: { wildpath: { summonTokens: { sceneId: scene.id, tokenIds: tokens.map(token => token.id) },
                            conditionEffect: { concentration: { sourceRef: `token:${casterToken.id}`,
                                    ...(cast ? { cast } : {}) } } } } }]);
        if (killed)
            for (const corpse of killed.slice(0, count))
                await corpse.update({ "flags.wildpath.risen": true });
        await joinCombat(combat, casterToken, tokens, summonInitiative(spec, base));
        // Last: its Hit Points, its place in the turn order and its conditions are read above.
        if (spec.replacesSource) {
            for (const token of tokens)
                await carryConditions(casterToken, token, scene, combat);
            await removeTokens(scene, [casterToken.id]);
        }
        return tokens;
    }
    /**
     * What lies on `source` comes to `token`, which takes its place (the owner, Q162): every condition, and every custom effect
     * another creature gave it (as giveFormConditions picks them), with its giver, DC, concentration and time left, as no new
     * application. Not one that holds only within an area or its giver's reach (`sourceFar`: a Grapple) `token` stands outside of.
     */
    async function carryConditions(source, token, scene, combat) {
        const own = new Set(effectsFrom(source.actor, source.actor, game, { disabled: true }));
        const reaches = (effect) => {
            const regionId = effect.flags?.wildpath?.conditionEffect?.metadata?.regionId;
            const area = regionId ? scene.regions?.get(regionId)?.flags?.wildpath?.area : null;
            if (regionId && !(area && areaCovers(area, token)))
                return false;
            const feet = Math.min(...effectEndings(effect).filter(ending => ending.when === "sourceFar").map(ending => Number(ending.feet)));
            const giver = Number.isFinite(feet) ? effectGiverActor(effect, globalThis.fromUuidSync, game)?.uuid : null;
            const apart = !giver ? [] : [...scene.tokens].filter(other => other.actor?.uuid === giver)
                .map(other => tokenDistance(token, other, { committed: true })).filter((distance) => distance !== null);
            return !apart.length || (Math.min(...apart) <= feet);
        };
        const laid = [...(source.actor?.effects ?? [])].filter(effect => {
            const flag = effect.flags?.wildpath?.conditionEffect;
            return ((effect.type === "condition") || (Boolean(flag?.sourceRef ?? flag?.originRef) && !own.has(effect))) && reaches(effect);
        });
        // V14 counts one that began on its source's turn by that Combatant, which goes with it.
        const [was, now] = [source, token].map(entry => combatantOf(entry, combat)), before = was?.id, after = now?.id;
        // One from before this fight counts from the round its creature joined it.
        if (laid.length && was && now && (was.roundJoined !== now.roundJoined))
            await combat?.updateEmbeddedDocuments?.("Combatant", [{ _id: now.id, roundJoined: was.roundJoined }]);
        if (laid.length)
            await token.actor?.createEmbeddedDocuments?.("ActiveEffect", laid.map(effect => {
                const data = effect.toObject();
                delete data._id;
                return (before && after && (data.start?.combatant === before)) ? { ...data, start: { ...data.start, combatant: after } } : data;
            }), { wildpath: { applied: false } });
    }
    /**
     * Summons join their caster's combat (Q32): with Initiative of their own, rolled once for the cast (each creature it
     * brings shares it, Q99's default) by this active GM under the dice policy; or (`summoner`, a controlled mount) at the
     * caster's, right after it; or not at all (`none`). One that rolls above the current turn first acts next round.
     */
    async function joinCombat(combat, casterToken, tokens, initiative) {
        const casterCombatant = combatantOf(casterToken, combat);
        if (!combat || !casterCombatant || (initiative === "none") || !tokens.length)
            return;
        // shortcut: a creature tied with the caster but sorted after it still goes before its mount; fine for whole-number initiative.
        const behind = (index) => ((initiative === "summoner") && (typeof casterCombatant.initiative === "number"))
            ? casterCombatant.initiative - ((index + 1) / 1000) : null;
        // Behind a caster that took another's place in the order (turnPlace), it stands there too, not where its number would.
        const placed = (own, index) => (((own !== null) && movedPlace(casterCombatant))
            ? { flags: { wildpath: { turnPlace: { own, initiative: turnPlace(casterCombatant).initiative - ((index + 1) / 1000) } } } } : {});
        const created = (await combat.createEmbeddedDocuments?.("Combatant", tokens.map((token, index) => ({ tokenId: token.id,
            sceneId: casterToken.parent?.id, actorId: token.actorId ?? null, hidden: token.hidden ?? false,
            initiative: behind(index), ...placed(behind(index), index) }))));
        const [first, ...rest] = created ?? [];
        if ((initiative !== "own") || !first)
            return;
        await combat.rollInitiative?.([first.id]);
        // Closing a physical-dice prompt leaves it unrolled, and the rest so too.
        const rolled = combat.combatants?.get?.(first.id)?.initiative;
        if ((typeof rolled === "number") && rest.length)
            await combat.updateEmbeddedDocuments?.("Combatant", rest.map(combatant => ({ _id: combatant.id, initiative: rolled })));
    }
    /** Its Hit Points and AC on the summoned Token's own Actor, and its rules as a feature of it named `label`. */
    async function applySummonBonuses(token, bonuses, label) {
        const actor = token.actor;
        if (!actor?.update)
            return;
        const health = actor.system?.resources?.health ?? {};
        const updates = {};
        if (bonuses.hp)
            Object.assign(updates, { "system.resources.health.base": (Number(health.base) || 0) + bonuses.hp,
                "system.resources.health.value": (Number(health.value) || 0) + bonuses.hp });
        // shortcut: a summon whose AC is worked out (not typed) does not gain the bonus; converted creatures' AC is typed.
        const typedAc = actor.system?.defenses?.ac?.value;
        if (bonuses.ac && (typedAc != null))
            updates["system.defenses.ac.value"] = Number(typedAc) + bonuses.ac;
        // Hit Points raised with its maximum are no healing (WildPathActor#receiveHealing).
        if (Object.keys(updates).length)
            await actor.update(updates, { wildpath: { notHealing: true } });
        if (bonuses.rules.length)
            await actor.createEmbeddedDocuments?.("Item", [{ type: "feature", img: "icons/svg/upgrade.svg",
                    name: label, system: { active: true, ruleElements: structuredClone(bonuses.rules) } }]);
    }
    /** Its caster's summons from one Action, oldest first, beyond the `keep` newest: dismissed. */
    async function dismissPastLimit(casterUuid, actionId, keep) {
        const ours = (flag) => (flag?.casterUuid === casterUuid) && ((flag.actionId ?? null) === actionId);
        // A copy counts once, by its Actor's prototype Token: with any number of Tokens, or none (one left on no Scene).
        const copies = [...(game.actors ?? [])].flatMap(actor => {
            const flag = actor.prototypeToken?.flags?.wildpath?.summon;
            // Through a standing Token's dismissal, if any, so it raises `creature.dismissed` as any other ending does.
            const end = () => {
                const scene = [...(game.scenes ?? [])].find(scene => [...scene.tokens].some(token => token.actorId === actor.id));
                const token = scene && [...scene.tokens].find(token => token.actorId === actor.id);
                return (scene && token) ? dismiss(scene, [token.id]) : dismissCopy(actor.id);
            };
            return (ours(flag) && flag.of && isCopy(actor)) ? [{ id: actor.id, at: Number(flag.at) || 0, end }] : [];
        });
        const copyIds = new Set(copies.map(copy => copy.id));
        // A Token of the GM's Duplicate of a copy counts as any summon's: it alone is dismissed.
        const tokens = [...(game.scenes ?? [])].flatMap(scene => [...scene.tokens].flatMap(token => {
            const flag = token.flags?.wildpath?.summon;
            return (ours(flag) && !(flag.of && copyIds.has(String(token.actorId)))) ? [{ at: Number(flag.at) || 0, end: () => dismiss(scene, [token.id]) }] : [];
        }));
        const mine = [...tokens, ...copies].sort((a, b) => a.at - b.at);
        for (const { end } of mine.slice(0, Math.max(mine.length - keep, 0)))
            await end();
    }
    /** Its caster dies (the Dead condition): the summons that go with it (a Homunculus Servant) are dismissed. */
    async function onCasterDead(effect) {
        if (!isActiveGM() || ![...(effect.statuses ?? [])].includes("dead") || !effect.parent?.uuid)
            return;
        for (const scene of game.scenes ?? []) {
            const gone = [...scene.tokens].filter(token => {
                const flag = token.flags?.wildpath?.summon;
                return flag?.endsWithSummoner && (flag.casterUuid === effect.parent.uuid);
            }).map(token => token.id);
            if (gone.length)
                await dismiss(scene, gone);
        }
    }
    /** Its gear put away, unattuned or `gone` (deleted, handed over): the summons that last only with it leave (`itemGone`, `itemLost`). */
    async function onItemEnded(item, { gone = false } = {}) {
        const endings = (isActiveGM() && item?.actor) ? itemEndings(item, gone) : [];
        if (!endings.length)
            return;
        for (const scene of game.scenes ?? []) {
            const left = [...scene.tokens].filter(token => {
                const flag = token.flags?.wildpath?.summon;
                return (flag?.metadata?.fromItem === item.uuid) && endings.some(when => endsOn(flag, when));
            }).map(token => token.id);
            if (left.length)
                await dismiss(scene, left);
        }
    }
    /**
     * A finished move that leaves a summon and its summoner more than its `sourceFar` ending's feet apart, whoever moved,
     * or that takes it more than its `placeFar` ending's feet from where it appeared, sends it away. Measured to the nearest of its summoner's Tokens on its Scene; with none there it is not judged.
     */
    async function onMoved(event) {
        if (!["movement.completed", "movement.interrupted"].includes(String(event?.type)) || !isActiveGM())
            return;
        const ref = parseEntityRef(event?.data?.tokenRef);
        const scene = ref.ok ? [...(game.scenes ?? [])].find(entry => entry.id === String(ref.scope)) : null;
        const mover = scene?.tokens.get(String(ref.id));
        if (!scene || !mover?.actor)
            return;
        const far = [...scene.tokens].filter(token => {
            const flag = token.flags?.wildpath?.summon;
            if (!flag?.endsWhen || ((token.id !== mover.id) && (flag.casterUuid !== mover.actor.uuid)))
                return false;
            const within = (when) => Math.min(...effectEndings(flag).filter(ending => ending.when === when).map(ending => Number(ending.feet)));
            const there = flag.placed ? Object.create(token, { _source: { value: flag.placed } }) : null;
            if (there && ((tokenDistance(token, there, { committed: true }) ?? 0) > within("placeFar")))
                return true;
            const feet = within("sourceFar");
            const apart = [...scene.tokens].filter(other => other.actor?.uuid === flag.casterUuid)
                .map(other => tokenDistance(token, other, { committed: true })).filter((distance) => distance !== null);
            return Number.isFinite(feet) && (apart.length > 0) && (Math.min(...apart) > feet);
        }).map(token => token.id);
        if (far.length)
            await dismiss(scene, far);
    }
    /**
     * Summons that turn on their summoner (`ends.control: "hostile"`) and stay: no controller, and a disposition against the
     * one they had. Their link is kept, so what ends them (rounds, concentration, a limit) still does.
     */
    async function turnHostile(scene, tokenIds) {
        if (!isActiveGM())
            return;
        for (const token of tokenIds.map(id => scene.tokens.get(id))) {
            if (!token?.actor)
                continue;
            const summoner = await fromUuid(String(summonerUuid(token)));
            const side = (summoner ? creatureToken(summoner, game)?.disposition : null) ?? 1;
            await companions.setControllers(token.actor, { controllers: [], kind: "summon" });
            await token.update?.({ disposition: (side < 0) ? 1 : -1 });
        }
    }
    /** A concentration summon's marker ending (concentration broken, or removed by hand) dismisses its summons. */
    async function onEffectDeleted(effect) {
        const link = effect.flags?.wildpath?.summonTokens;
        if (!link || !isActiveGM())
            return;
        for (const { scene, ids } of standing(link))
            await dismiss(scene, ids);
    }
    /** A summon's count carried on from here. */
    const recount = (token, { createdAt, lasted }) => token.update({ "flags.wildpath.summon.createdAt": createdAt, "flags.wildpath.summon.lasted": lasted });
    /** On every Scene: `run` on each summon with rounds, one after another, then `leave` for those it answers true. */
    async function eachTimed(run, leave) {
        for (const scene of game.scenes ?? []) {
            const ended = [];
            // One gone meanwhile, or failing, takes no other along.
            for (const token of [...scene.tokens])
                try {
                    const flag = token.flags?.wildpath?.summon;
                    if (flag && (Number(flag.rounds) > 0) && scene.tokens.get(token.id) && await run(token, flag, scene))
                        ended.push(token.id);
                }
                catch (error) {
                    logger.warn("Wild Path | A summon failed as its time was counted", error);
                }
            try {
                if (ended.length)
                    await leave(scene, ended);
            }
            catch (error) {
                logger.warn("Wild Path | A summon failed as its time ran out", error);
            }
        }
    }
    let clockQueue = Promise.resolve();
    /** `run` after what world time, or a fight's end, still has to do. A turn's start never waits for that: a dismissal may ask a player. */
    const queued = (run) => (clockQueue = clockQueue.then(run));
    /** At a turn's start, `combat` takes up the summons on its Scene (joinedClock), and those whose rounds have run out leave. */
    async function onTurnStart(combat) {
        if (!isActiveGM())
            return;
        await eachTimed(async (token, flag, scene) => {
            if (combat?.combatant?.sceneId === scene.id) {
                const summoner = await fromUuid(flag.casterUuid);
                const joined = joinedClock(flag, combat, combatOf(creatureToken(summoner, game), game) ?? combatOf(token, game), game);
                if (joined)
                    await recount(token, joined);
            }
            const live = token.flags?.wildpath?.summon;
            const counting = live ? countingFight(live, game) : null;
            // Another fight's own turns end what it counts.
            return (!counting || (counting.id === combat?.id)) && summonExpired(live, combat, worldTimeOf(game));
        }, spellEnds);
    }
    /**
     * World time moved on by `seconds` to `now` (the updateWorldTime hook's), on the active GM: the summons whose time is up
     * leave, on every Scene, as at a turn's start. One that `fades` does so only in the fight that counts it, and not when the
     * time that passed covers its fading too. One whose rounds had run out before this change (a round that moves the clock) is
     * left to that fight's turn, so it starts to fade once.
     */
    async function onWorldTime(seconds, now = worldTimeOf(game)) {
        if (!isActiveGM() || !seconds)
            return;
        await queued(() => eachTimed(async (token, read) => {
            const clock = clockAfter(read, seconds, now);
            if (clock)
                await recount(token, clock);
            return summonExpired(token.flags?.wildpath?.summon, countingFight(read, game), now);
        }, async (scene, ids) => {
            const gone = [], fading = [];
            for (const id of ids) {
                const flag = scene.tokens.get(id)?.flags?.wildpath?.summon;
                const fight = flag ? countingFight(flag, game) : null;
                // Read again: that turn may have made it fade meanwhile.
                if (!flag || !summonExpired(flag, fight, now))
                    continue;
                if (!fight || !flag.fades || timeUp(flag, Number(flag.rounds) + flag.fades, fight, now))
                    gone.push(id);
                else if (!summonExpired(flag, fight, now - seconds))
                    fading.push(id);
            }
            if (gone.length)
                await dismiss(scene, gone);
            if (fading.length)
                await spellEnds(scene, fading);
        }));
    }
    /**
     * A combat ended (the deleteCombat hook), on the active GM: what still faded in it leaves, and each other summon whose rounds
     * it counted keeps the time it has lasted and goes on by world time, or in the next fight that reaches it (joinedClock).
     */
    async function onCombatEnded(combat) {
        if (!isActiveGM())
            return;
        const now = worldTimeOf(game);
        await queued(() => eachTimed(async (token, flag) => {
            if (flag.createdAt?.combatId !== combat.id)
                return false;
            if (flag.fades === null)
                return true;
            await recount(token, carriedClock(flag, combat, null, now));
            return false;
        }, dismiss));
    }
    /**
     * A summon's Token gone (dismissed or deleted by hand): its compendium creature's import goes with its last Token, and
     * its spell's concentration with its last creature. Only a summon's: a Token the GM placed of an Actor by hand never
     * removes it. Not one taken to another Scene (onTokenMoved).
     */
    async function onTokenDeleted(token) {
        // Every way it leaves ends here: dismissed, its time up, or deleted by hand. One at 0 Hit Points was already told.
        if (Number(token.actor?.system?.resources?.health?.value) > 0)
            summonEnded(token, "left", { game, logger });
        // A summon's, or what an ooze split into (`replaced`): never one the GM placed of the import by hand.
        if (token.actorId && (token.flags?.wildpath?.summon || token.flags?.wildpath?.replaced))
            await removeUnusedImport(token.actorId);
        const casterUuid = summonerUuid(token);
        if (casterUuid && isActiveGM())
            await endEmptySpells(String(casterUuid));
    }
    /**
     * A summon's Token created with no Actor (its deletion undone after its import went): its compendium creature is
     * imported again and the Token stands for it; its own changes (its delta) apply to the new import as to the old.
     */
    async function onTokenCreated(token) {
        const sourceUuid = token.flags?.wildpath?.summon?.sourceUuid;
        if (!sourceUuid || token.actor || !isActiveGM())
            return;
        placing += 1;
        try {
            const source = await fromUuid(sourceUuid);
            const base = source ? await worldActor(source) : null;
            if (base?.id)
                await token.update?.({ actorId: base.id });
        }
        finally {
            await placed();
        }
    }
    return { afterResolution, onEffectDeleted, onTurnStart, onWorldTime, onCombatEnded, onCasterDead, onTokenDeleted, onTokenMoved, onTokenCreated, onItemEnded, onMoved, onDamaged, turnHostile, dismiss, dismissCast };
}
