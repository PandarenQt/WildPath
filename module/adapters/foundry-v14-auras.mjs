import { effectsFrom } from "../helpers/effect-sources.mjs";
import { summonerUuid } from "../helpers/related-creatures.mjs";
import { isCreatureType } from "../helpers/creature-facts.mjs";
import { createFoundryV14TacticalGridAdapter } from "./foundry-v14-tactical-grid-adapter.mjs";
import { fieldDistance, feetApart, feetToFields } from "../helpers/grid-footprints.mjs";
import { WILDPATH } from "../config.mjs";
import { bestAuraCopies, placeRuleProblem, standingAuraRule } from "../helpers/rule-elements.mjs";
import { creatureTokens, deadCreature, isWhereItIs, planeOf } from "./foundry-v14-creature-tokens.mjs";
import { floorBetween } from "./foundry-v14-cover.mjs";
import { ineligibleTarget } from "./foundry-v14-senses.mjs";
import { onGround } from "../helpers/senses.mjs";
import { rulesVersion } from "../helpers/rules-version.mjs";
const footprintOf = (adapter, token) => adapter.tokenToSpace(token).footprint ?? null;
const apart = feetApart;
/**
 * Where a Scene's own Token stands, kept until a rule moves (rulesVersion), as every attack of an action bar and every
 * creature's auras ask it of the same Tokens. Never for a dragged Token's preview, which moves without one.
 */
const FOOTPRINTS = new WeakMap();
function keptFootprint(adapter, token) {
    let kept = FOOTPRINTS.get(token);
    if (kept?.version !== rulesVersion())
        FOOTPRINTS.set(token, kept = { version: rulesVersion(), footprint: footprintOf(adapter, token) });
    return kept.footprint;
}
/** Where a Token was moved to (its document's `_source`), whatever its movement animation shows. */
const movedTo = (adapter, token) => {
    const at = token._source;
    return adapter.tokenToSpace(token, at ? { position: { x: at.x, y: at.y, elevation: at.elevation } } : {}).footprint ?? null;
};
/** Whether two creatures are on one plane (planeOf): an aura or an ally on another (an Ethereal one) does not reach. */
const samePlane = (a, b) => planeOf(a.actor) === planeOf(b.actor);
/** Whether an aura of `affects` from `bearer` reaches the creature standing at `token`, by their dispositions. */
function affectsToken(affects, bearer, token) {
    if (affects === "all")
        return true;
    const relation = (bearer.disposition ?? 0) * (token.disposition ?? 0);
    return affects === "enemies" ? relation < 0 : ((relation > 0) && (bearer.disposition === token.disposition));
}
/**
 * Whether an ally of `attacker` (its disposition), other than the attacker and not Incapacitated, stands within 5 ft
 * of `target` (Pack Tactics). `footprint` is where the target stands; its Token's own when omitted.
 */
export function allyNearTarget(attacker, target, footprint = null) {
    const scene = target?.parent;
    if (!attacker || !scene)
        return false;
    const adapter = createFoundryV14TacticalGridAdapter({ scene });
    const at = footprint ?? footprintOf(adapter, target);
    if (!at)
        return false;
    const conditions = WILDPATH.CONDITIONS ?? {};
    return [...scene.tokens].some(token => {
        if ((token.id === attacker.id) || (token.id === target.id) || !affectsToken("allies", attacker, token) || !samePlane(token, target))
            return false;
        const statuses = [...(token.actor?.statuses ?? [])];
        if (!token.actor || statuses.some(status => conditions[status]?.endsConcentration))
            return false;
        const ally = keptFootprint(adapter, token);
        return !!ally && (apart(ally, at, scene.grid.distance) <= 5);
    });
}
/** Whether `other` is an ally of `token` by disposition (not `token` itself). */
export function alliedTokens(token, other) {
    return !!(token && other) && (token.id !== other.id) && affectsToken("allies", token, other);
}
/**
 * The ids of `token`'s allies on its Scene, by disposition, not `token` itself: what an attack context names
 * (`attack.attackerAllies`), so an aura's rule can grant its bearer's allies alone (Rage of the Wilds' Wolf).
 */
export function alliesOf(token) {
    return [...(token?.parent?.tokens ?? [])].filter(other => alliedTokens(token, other)).map(other => other.id);
}
/**
 * The Token on `scene` that gave `effect` to its creature (the effect names its source: effect-sources.mjs), or null.
 */
export function effectGiver(effect, holder, scene) {
    return [...(scene?.tokens ?? [])].find(token => token.actor
        && effectsFrom(holder, token.actor)
            .some(entry => entry.id === effect.id)) ?? null;
}
/**
 * 2024 Help with an attack: whether `target` has a Distracted effect whose helper is an ally of `attacker` (and not the
 * attacker): that ally's attack roll against it has Advantage (`attack.helpedByAlly`).
 */
export function helpedByAlly(attacker, target) {
    const scene = attacker?.parent;
    if (!attacker || !scene || !target)
        return false;
    return [...(target.effects ?? [])].some(effect => !effect.disabled && new Set(effect.statuses ?? []).has("distracted")
        && alliedTokens(attacker, effectGiver(effect, target, scene)));
}
/** How far `other` stands from `token`, in feet, when it is `token` itself (0) or its ally by disposition; else null. */
export function allyDistance(token, other) {
    if (!token || !other)
        return null;
    if (token.id === other.id)
        return 0;
    if (!token.parent || !affectsToken("allies", token, other))
        return null;
    return tokenDistance(token, other);
}
/**
 * How far `other` stands from `token` on its Scene, in feet, between their spaces (feetApart); null when either has none. With
 * `committed`, from where each was written to (`_source`), not where its movement animation has it.
 */
export function tokenDistance(token, other, { committed = false } = {}) {
    const scene = token.parent;
    if (!scene)
        return null;
    const adapter = createFoundryV14TacticalGridAdapter({ scene });
    const at = (each) => (committed ? each._source : undefined);
    const footprintOf = (each) => adapter.tokenToSpace(each, at(each) ? { position: { x: at(each).x, y: at(each).y, elevation: at(each).elevation } } : {}).footprint ?? null;
    const [from, to] = [footprintOf(token), footprintOf(other)];
    return (from && to) ? apart(from, to, scene.grid.distance) : null;
}
/**
 * Whether a creature an Action could target stands in its range: another Token on `token`'s Scene its `targeting.eligible`
 * admits (ineligibleTarget), within its range's feet (`normal`, else `distance`; any distance without one) between their
 * footprints. A GM-hidden Token is left out, so a Player's action bar does not tell of it. An Action's `requires` reads it as
 * `eligibleTargetInRange` (Pipes of the Sewers' Sway Rats: "when an eligible uncontrolled swarm is available", Q18 6).
 */
export function eligibleTargetInRange(definition, token) {
    if (!definition || !token?.parent)
        return false;
    const range = definition.range;
    const feet = Number(range?.normal?.value ?? range?.distance?.value);
    return [...token.parent.tokens].some(other => other.actor && (other.id !== token.id) && (other.hidden !== true)
        && !ineligibleTarget(definition.targeting?.eligible, other, token)
        && (!Number.isFinite(feet) || ((tokenDistance(token, other) ?? Infinity) <= feet)));
}
/**
 * Whether a creature on `there` stands within `radius` feet of one on `from`, in the spaces around it (createReachFootprint's):
 * one wholly inside its own spaces is not.
 */
function within(scene, from, there, radius) {
    if (from?.box)
        return !!there && (apart(from, there, scene.grid.distance) <= radius);
    const layers = feetToFields(radius, scene.grid.distance);
    return !!from && !!there && there.fields.some(field => {
        const distance = Math.min(...from.fields.map(own => fieldDistance(own, field, from.topology)));
        return (distance > 0) && (distance <= layers);
    });
}
/**
 * The other Tokens within `radius` feet of `bearer` on its Scene (a creature's own Emanation, 2024): all of them, or
 * only its enemies (the opposite disposition: "each creature of its choice"). With `notSummoner`, never the creature that
 * summoned it (a spirit's "(other than you)": Festering Aura, Whispering Aura); a summon placed by hand names nobody.
 * Never a dead one (deadCreature) unless `dead`, nor one a floor shuts off (floorBetween).
 */
export function tokensAround(bearer, { radius, affects = "others", notSummoner = false, dead = false }) {
    const scene = bearer?.parent;
    if (!bearer || !scene || !(Number(radius) > 0))
        return [];
    const adapter = createFoundryV14TacticalGridAdapter({ scene });
    const from = footprintOf(adapter, bearer);
    const summoner = notSummoner ? summonerUuid(bearer) : null;
    return [...scene.tokens].filter(token => (token.id !== bearer.id) && token.actor && (dead || !deadCreature(token.actor)) && (!summoner || (token.actor.uuid !== summoner))
        && ((affects !== "enemies") || affectsToken("enemies", bearer, token)) && within(scene, from, footprintOf(adapter, token), Number(radius))
        && !floorBetween(bearer, token));
}
const NEAR_FEET = Object.freeze(Array.from({ length: 12 }, (_, index) => (index + 1) * 5));
/**
 * How many enemies stand near `token` (by disposition, on its plane, living and not GM-hidden), by distance in feet: a rule
 * asks `{atLeast: {path: "enemiesWithin.10", value: 2}}`, for 5 to 60 in steps of 5. The Scene is measured only when a
 * rule reads one.
 */
export function enemiesWithin(token) {
    let distances = null;
    const measure = () => {
        const scene = token?.parent;
        if (!token || !scene)
            return [];
        const adapter = createFoundryV14TacticalGridAdapter({ scene });
        const at = footprintOf(adapter, token);
        return !at ? [] : [...scene.tokens].filter(other => other.actor && !other.hidden && affectsToken("enemies", token, other)
            && samePlane(token, other) && !deadCreature(other.actor)).map(other => footprintOf(adapter, other))
            .map(there => (there ? apart(at, there, scene.grid.distance) : Infinity));
    };
    return Object.defineProperties({}, Object.fromEntries(NEAR_FEET.map(feet => [feet, { enumerable: true,
            get: () => (distances ??= measure()).filter(distance => distance <= feet).length }])));
}
/**
 * How many creatures but `token`'s own (and `around`'s, when that is another) stand on its Scene and fit: `side` as `token`'s
 * creature sees it, `creatureType`, a `status`, and `within` feet of `around`, on its plane, living and not GM-hidden. An object or a
 * vehicle is no creature, unless "object" is the type asked for.
 */
export function countCreatures(token, { within: feet, side, creatureType, status } = {}, around = token) {
    const scene = token?.parent;
    if (!token || !scene || !around)
        return 0;
    const adapter = createFoundryV14TacticalGridAdapter({ scene });
    const at = feet ? footprintOf(adapter, around) : null;
    const near = (other) => {
        const there = at && footprintOf(adapter, other);
        return !!there && (apart(at, there, scene.grid.distance) <= feet);
    };
    return [...scene.tokens].filter(other => {
        const actor = other.actor;
        if (!actor || other.hidden || (other.id === token.id) || (other.id === around.id) || deadCreature(actor) || !samePlane(around, other))
            return false;
        return (creatureType ? isCreatureType(actor, creatureType) : ((actor.system?.details?.type !== "object") && (actor.type !== "vehicle"))) && (!side || affectsToken(side, token, other))
            && (!status || new Set(actor.statuses ?? []).has(status)) && (!feet || near(other));
    }).length;
}
/**
 * Whether a creature is in the air (`attack.targetFlying`): above its Level's floor.
 * shortcut: one standing on something raised that is no Level counts too; upgrade with its movement action if a table needs it.
 */
export function inTheAir(token) {
    return !!token && !onGround(token);
}
/** Whether a creature fails an aura's `eligible` (ineligibleTarget, `source` its bearer); one with no Token is judged as its own bearer. */
const leftOut = (aura, creature, bearer) => Boolean(aura.eligible)
    && ineligibleTarget(aura.eligible, creature, bearer);
export function createFoundryAuras() {
    /**
     * Rule owners (`{ruleElements, source}`) the auras around `actor`'s Tokens grant it; without a Token, its own that reach it.
     * With `standing` only the rules it is prepared with (standingAuraRule), judged where each Token was moved to, not where its
     * animation has it, and never asking a Token V14 has not built yet for its creature; else only the others.
     * Neither `actor` nor another creature counts at a Token on a Scene it is not on (isWhereItIs).
     */
    function ownersFor(actor, { standing = false } = {}) {
        const tokens = creatureTokens(actor).filter(isWhereItIs);
        const owners = [];
        const given = (aura) => aura.ruleElements.filter(rule => standing ? (standingAuraRule(rule) && !placeRuleProblem(rule)) : !standingAuraRule(rule));
        // Played without a map (its sheet alone), it still has its own aura; `bearerOnly` needs another creature near.
        if (!tokens.length) {
            const self = { id: "", actor };
            return bestAuraCopies((actor.getAuras?.() ?? []).filter(aura => !aura.bearerOnly && (aura.affects !== "enemies") && given(aura).length && !leftOut(aura, self, self))
                .map(aura => ({ ruleElements: given(aura), source: { ...(aura.source ?? {}), aura: aura.id, bearerTokenId: null } })));
        }
        for (const token of tokens) {
            const scene = token.parent;
            if (!scene)
                continue;
            const adapter = createFoundryV14TacticalGridAdapter({ scene });
            const at = (each) => standing ? movedTo(adapter, each) : keptFootprint(adapter, each);
            const near = (bearer, other, radius) => within(scene, at(bearer), at(other), radius) && !floorBetween(bearer, other);
            for (const bearer of scene.tokens) {
                if (standing && bearer.isLazyDelta)
                    continue;
                for (const aura of bearer.actor?.getAuras?.() ?? []) {
                    const ruleElements = given(aura);
                    if (!ruleElements.length)
                        continue;
                    const reaches = aura.bearerOnly
                        ? (bearer.id === token.id) && [...scene.tokens].some(other => (other.id !== bearer.id) && !(standing && other.isLazyDelta) && !!other.actor && samePlane(bearer, other)
                            && affectsToken(aura.affects, bearer, other) && near(bearer, other, aura.radius) && !leftOut(aura, other, bearer) && isWhereItIs(other))
                        // Its bearer whatever its disposition: a neutral creature has no allies, but keeps its own aura.
                        : (bearer.id === token.id) ? (aura.affects !== "enemies")
                            : affectsToken(aura.affects, bearer, token) && samePlane(bearer, token) && near(bearer, token, aura.radius);
                    if (!reaches || (!aura.bearerOnly && leftOut(aura, token, bearer)) || !isWhereItIs(bearer))
                        continue;
                    owners.push({ ruleElements, source: { ...(aura.source ?? {}), aura: aura.id, bearerTokenId: bearer.id, ...(bearer.uuid ? { bearer: bearer.uuid } : {}) } });
                }
            }
        }
        // One copy of the same aura (two paladins' Auras of Protection, or one bearer's two Tokens): the best for it.
        return bestAuraCopies(owners);
    }
    return { ownersFor };
}
