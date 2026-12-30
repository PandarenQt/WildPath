/**
 * A creature's senses on its Token (Foundry 14): its sight range and vision mode, and its detection modes, follow its
 * senses (`system.senses`, helpers/senses.mts) as dnd5e's do. Darkvision, Truesight and Devil's Sight see in the dark
 * (vision mode `darkvision`, the best range of the three); Truesight and Devil's Sight also see through magical Darkness
 * (registerDarknessSight); Truesight sees everything within its range (`seeAll`); Tremorsense feels what touches the
 * ground (`feelTremor`); Blindsight perceives without sight (`blindsight`, registered here). A `blindBeyond` limit caps
 * its sight, light perception, Truesight and See Invisibility at that range. A sense that notices only some creatures
 * (`system.limitedSenses`) has a mode of its own beside (LIMITED_MODES, registerLimitedSenses).
 */
import { obscured, onGround, perceives, senseRange, senseReaches, unseenBy } from "../helpers/senses.mjs";
import { inBrightLight, lightAt, sunlightContext } from "./foundry-v14-sunlight.mjs";
import { areaObscurityAt } from "./foundry-v14-persistent-areas.mjs";
import { roomToGrow } from "./foundry-v14-occupancy.mjs";
import { steppedSize } from "./foundry-v14-token-size.mjs";
import { environmentContext } from "./foundry-v14-environment.mjs";
import { tokensHostile } from "./foundry-v14-hostility.mjs";
import { COVER_ORDER, coverBetween, curtainBetween, foundrySightCollision, heldCover } from "./foundry-v14-cover.mjs";
import { createFoundryV14TacticalGridAdapter, foundryTokenCreatureSize } from "./foundry-v14-tactical-grid-adapter.mjs";
import { CREATURE_SIZE_ORDER, feetApart } from "../helpers/grid-footprints.mjs";
import { conditionsFrom } from "../helpers/effect-sources.mjs";
import { relatedCreatures, summonerFromToken } from "../helpers/related-creatures.mjs";
import { movementSpeeds } from "../helpers/movement-modes.mjs";
import { evaluatePredicate } from "../helpers/predicates.mjs";
import { actionTags } from "../helpers/rule-elements.mjs";
import { alliedTokens, countCreatures, enemiesWithin, tokenDistance } from "./foundry-v14-auras.mjs";
import { deadCreature, mountOf, ownTurnCombat, planeOf, planeSeenBy } from "./foundry-v14-creature-tokens.mjs";
import { WILDPATH } from "../config.mjs";
/** Each sense that can notice only some creatures, and the detection mode it is like: its own is `<mode>Of`. */
const LIMITED_MODES = Object.freeze({ blindsight: "blindsight", tremorsense: "feelTremor", truesight: "seeAll",
    seeInvisibility: "seeInvisibility" });
/** Its creature's senses applied to a Token's prepared sight and detection modes (before Foundry fills the rest). */
export function applySensesToToken(token) {
    const senses = token.actor?.system?.senses;
    if (!senses)
        return;
    const range = (sense) => Math.max(Number(senses[sense]) || 0, 0);
    const limit = range("blindBeyond");
    const sight = Math.max(range("darkvision"), range("truesight"), range("devilsSight"));
    // Its sight stays on or off as its Token is set; its range and mode are its senses'.
    token.sight.range = limit ? Math.min(sight, limit) : sight;
    // Blind beyond a radius: lit places past it are unseen too (Foundry's light perception is otherwise unlimited).
    if (limit)
        token.detectionModes.lightPerception = { enabled: true, range: limit };
    token.sight.visionMode = sight > 0 ? "darkvision" : "basic";
    // The sight-based modes stop at the limit too; Tremorsense and Blindsight perceive without sight.
    const seen = (distance) => (limit ? Math.min(distance, limit) : distance);
    const modes = [["seeAll", seen(range("truesight"))], ["feelTremor", range("tremorsense")], ["blindsight", range("blindsight")],
        ["seeInvisibility", seen(range("seeInvisibility"))]];
    for (const [id, distance] of modes) {
        if (distance > 0)
            token.detectionModes[id] = { enabled: true, range: distance };
    }
    for (const [sense, mode] of Object.entries(LIMITED_MODES)) {
        const reach = Math.max(0, ...(token.actor?.system?.limitedSenses ?? []).filter(entry => entry.sense === sense).map(entry => entry.range));
        if (reach > 0)
            token.detectionModes[`${mode}Of`] = { enabled: true, range: ["blindsight", "tremorsense"].includes(sense) ? reach : seen(reach) };
    }
}
/**
 * Devil's Sight and Truesight see through magical Darkness (2024): a Token with either has a vision source of the
 * highest priority, which a darkness source neither blinds (`PointVisionSource`: blinded while its priority is at most
 * the darkness's) nor walls off (a polygon skips edges of a lower priority than its own). Others keep priority 0, so
 * any Darkness blinds them. Its range is its sight's, the best of its senses that see in the dark.
 */
export function registerDarknessSight(config) {
    const tokens = config.Token;
    const Base = tokens?.objectClass;
    if (!tokens || !Base)
        return;
    class WildPathToken extends Base {
        /**
         * @inheritDoc A Token never drawn has no mesh: core makes one for an in-memory TokenDocument still among its Actor's
         * dependents (Actor#getTokenDocument's, a config preview) on that Actor's next update, then fails setting the
         * Invisible filter on it when a special status changes (live QA round 1). Its draw applies the statuses then.
         */
        _onApplyStatusEffect(statusId, active) {
            if (!this.mesh)
                return;
            super._onApplyStatusEffect?.(statusId, active);
        }
        /** @inheritDoc A creature on a plane its viewers can't see into is not drawn for them (planeHidesToken). */
        get isVisible() {
            return super.isVisible && !planeHidesToken(this);
        }
        /** @inheritDoc */
        _getVisionSourceData() {
            const data = super._getVisionSourceData();
            const senses = this.document?.actor?.system?.senses ?? {};
            return ((Number(senses.devilsSight) > 0) || (Number(senses.truesight) > 0)) ? { ...data, priority: Number.MAX_SAFE_INTEGER } : data;
        }
    }
    tokens.objectClass = WildPathToken;
}
/**
 * Whether the plane `seen` is on hides it from `viewer` (an Ethereal creature from one that isn't): the two are on different
 * planes and none of the senses that see into its plane (planeSeenBy) reaches it. `distance` in feet, unknown counts as within.
 */
export function hiddenByPlane(viewer, seen, distance = null) {
    const seenBy = planeSeenBy(seen);
    if (!seenBy || (planeOf(viewer) === planeOf(seen)))
        return false;
    return !seenBy.some(senseReaches(viewer, seen, distance));
}
/**
 * Whether this user's creatures can't see a drawn Token for the plane it is on, or for its being unseen by them. The GM and its owners always see it. On a
 * Scene with Token vision its viewers are the creatures now seeing for the user, those whose line of sight reaches it;
 * without, every creature there the user owns.
 */
function planeHidesToken(token) {
    const { game, canvas } = globalThis;
    if (game?.user?.isGM || token.document?.isOwner || !(planeSeenBy(token.document?.actor) || token.document?.actor?.system?.unseenBy?.length))
        return false;
    const { x, y } = token.center ?? { x: 0, y: 0 };
    const viewers = canvas?.visibility?.tokenVision
        ? (canvas.effects?.visionSources?.filter(source => Boolean(source.active) && (source.los?.contains?.(x, y) ?? true)) ?? []).map(source => source.object)
        : (canvas?.tokens?.placeables ?? []).filter(other => other.document.isOwner);
    // One unseen by some alone is not hidden from a user with no creature here.
    if (!viewers.length && !planeSeenBy(token.document?.actor))
        return false;
    return !viewers.some(viewer => {
        const [from, seen] = [viewer?.document?.actor, token.document.actor];
        if (!viewer?.document)
            return false;
        const distance = tokenDistance(viewer.document, token.document);
        return !hiddenByPlane(from, seen, distance)
            && !(unseenBy(seen, from) && obscured(from, { observed: seen ?? null, distance, grounded: onGround(token.document) }));
    });
}
/** Whether the plane a Token is on hides it from every player's creature on its Scene, so nothing public names it (isUnnamed). */
export function planeHidesFromPlayers(token) {
    return !token.actor?.hasPlayerOwner && planeHidesFrom(token, viewer => Boolean(viewer.actor?.hasPlayerOwner));
}
/** Whether the plane a Token is on hides it from `user`'s own creatures (this client's, by default) on its Scene (the turn order); never from the GM or its owners. */
export function planeHidesFromUser(token, user = globalThis.game?.user) {
    const own = user === globalThis.game?.user;
    const owned = ({ actor }) => Boolean(own ? actor?.isOwner : actor?.testUserPermission?.(user, "OWNER"));
    return Boolean(token) && !user?.isGM && !owned(token) && planeHidesFrom(token, owned);
}
/** Whether no creature on its Scene that `counts` sees into the plane a Token is on. */
function planeHidesFrom(token, counts) {
    return Boolean(planeSeenBy(token.actor)) && ![...(token.parent?.tokens ?? [])].some(viewer => counts(viewer)
        && !hiddenByPlane(viewer.actor, token.actor, tokenDistance(viewer, token)));
}
/**
 * Whether an attacker and its target see each other (2024): despite Blinded and Invisible (`perceives`), and in the
 * light each stands in (`obscured`): `seesTarget`, `seenByTarget`. `targetHidden` and `attackerHidden` mark one that
 * only light or distance hides (it would be perceived in light, or nearer a creature blind beyond a radius): every
 * creature's unseen rules read those (documents/actor.mjs), so
 * Invisible in Darkness is still one source of Disadvantage. `distance` in feet.
 */
export function attackSight({ attacker, target, attackerToken = null, targetToken = null, distance = null, targetLit = false }) {
    // Fog hides more than any darkness (Truesight doesn't pierce it), so a Heavily Obscured area wins over its light.
    // Fog sight (its own areas' or any's) reaching the other sees through it, out of it too, leaving the light under it.
    const reaches = (viewer, sense) => {
        const range = Number(viewer?.system?.senses?.[sense]) || 0;
        return (range > 0) && ((distance === null) || (distance <= range));
    };
    const at = (token, viewer) => (!reaches(viewer, "fogSight")
        && (areaObscurityAt(token, { exceptOf: reaches(viewer, "ownAreaSight") ? viewer.uuid ?? null : null }) === "heavily")
        ? "heavilyObscured" : lightAt(token));
    const lightsFor = (viewer) => {
        const own = at(targetToken, viewer);
        return { attacker: at(attackerToken, viewer), target: (targetLit && (own === "dark")) ? "light" : own };
    };
    const toAttacker = lightsFor(attacker);
    const toTarget = [attacker, target].some(viewer => reaches(viewer, "fogSight") || reaches(viewer, "ownAreaSight")) ? lightsFor(target) : toAttacker;
    const curtain = curtainBetween(attackerToken, targetToken);
    const perceivesTarget = perceives(attacker, target, { distance, grounded: onGround(targetToken) }) && !hiddenByPlane(attacker, target, distance);
    const perceivedByTarget = perceives(target, attacker, { distance, grounded: onGround(attackerToken) }) && !hiddenByPlane(target, attacker, distance);
    const targetHidden = perceivesTarget && obscured(attacker, { observed: target ?? null, distance, grounded: onGround(targetToken), observerLight: toAttacker.attacker,
        // A wall that only hides (Wall of Fire) hides as fog does: Blindsight reaching past it still perceives.
        observedLight: curtain ? "heavilyObscured" : toAttacker.target });
    const hidesAttacker = (observedLight) => perceivedByTarget && obscured(target, { observed: attacker ?? null, distance,
        grounded: onGround(attackerToken), observerLight: toTarget.target, observedLight });
    const seesTarget = perceivesTarget && !targetHidden;
    // Q168 (a): an attack through such a wall has Disadvantage, so the target not seeing its attacker either gives no
    // Advantage to cancel it; an attacker that perceives past it (Blindsight) has that Advantage.
    const attackerHidden = hidesAttacker((curtain && seesTarget) ? "heavilyObscured" : toTarget.attacker);
    return { seesTarget, seenByTarget: perceivedByTarget && !hidesAttacker(curtain ? "heavilyObscured" : toTarget.attacker), targetHidden, attackerHidden };
}
/**
 * Whether `viewer`'s creature sees `seen`'s on `scene` ("a creature you can see", one way): it perceives it (Blinded,
 * Invisible, light, Heavily Obscured: attackSight) and no wall blocking sight hides it entirely (Total Cover). A Token
 * sees itself. `distance` in feet between their spaces, worked out here when not given; `lit`: `seen` sheds its own
 * light as it acts, so plain darkness doesn't hide it (attackSight's `targetLit`); `space`: whether it sees the space
 * `seen` stands in, its creature's Invisible aside (a search for the hidden: foundry-v14-search.mts).
 */
export function tokenSees(scene, viewer, seen, { distance, lit = false, space = false } = {}) {
    if (!viewer?.actor || !seen?.actor)
        return false;
    if (viewer.id === seen.id)
        return true;
    if (distance === undefined)
        distance = tokenDistance(viewer, seen);
    const collides = foundrySightCollision(scene);
    if (collides && (coverBetween({ source: viewer, target: seen, collides }) === "total"))
        return false;
    // Its space: only `perceives` reads the seen creature, for its Invisible.
    const actor = seen.actor;
    const target = space ? { system: { details: actor.system?.details, resources: actor.system?.resources }, statuses: new Set([...(actor.statuses ?? [])].filter(status => status !== "invisible")) } : actor;
    return attackSight({ attacker: viewer.actor, target: target, attackerToken: viewer, targetToken: seen,
        distance, targetLit: lit }).seesTarget;
}
/**
 * How obscured the place a Token stands in is (2024), the strongest source winning: "heavily" in a Heavily Obscured
 * lasting area (Fog Cloud) or in darkness, magical or not; "lightly" in a Lightly Obscured lasting area (Web), in Dim
 * Light, or where the GM tags a Region or Scene `lightlyObscured` (fog, foliage: environmentContext); else null. A Scene
 * without Token vision is all Bright Light (Q60), so only an area or a tag obscures it there.
 */
export function obscurityAt(token) {
    if (!token?.parent)
        return null;
    const area = areaObscurityAt(token);
    if ((area === "heavily") || (lightAt(token) !== "light"))
        return "heavily";
    if (area || !inBrightLight(token) || (environmentContext(token).environment?.lightlyObscured === true))
        return "lightly";
    return null;
}
/**
 * The statuses the other living creatures on a Token's Scene have from its creature (`holding.attached`: a Stirge can't attack
 * while attached): those an effect naming it as its source gives.
 */
function holdingOf(token) {
    return Object.assign({}, ...[...(token.parent?.tokens ?? [])].filter(other => other.actor && (other.actor !== token.actor) && !deadCreature(other.actor))
        .map(other => conditionsFrom(other.actor, token.actor)));
}
/**
 * The least cover a Token has from the creatures hostile to it on its Scene, from each the better of the cover condition
 * it holds (heldCover) and the walls and creatures between (coverBetween), a wall that only hides it counted too: what 2024
 * Hide asks ("behind Three-Quarters Cover or Total Cover"). Null with no Scene or no foe there. A dead foe sees no one,
 * and a GM-hidden one is left out, so a player's action bar doesn't tell of it.
 */
export function coverFromFoes(token) {
    const scene = token?.parent;
    const collides = foundrySightCollision(scene, { curtains: true });
    if (!token || !scene || !collides)
        return null;
    let least = null;
    for (const foe of scene.tokens ?? []) {
        if (!foe.actor || (foe.id === token.id) || (foe.hidden === true) || deadCreature(foe.actor) || !tokensHostile(token, foe))
            continue;
        const held = heldCover(token, foe);
        const walls = (held === "total") ? held : coverBetween({ source: foe, target: token, collides });
        const degree = (COVER_ORDER.indexOf(walls) >= COVER_ORDER.indexOf(held)) ? walls : held;
        if ((least === null) || (COVER_ORDER.indexOf(degree) < COVER_ORDER.indexOf(least)))
            least = degree;
        if (least === "none")
            break;
    }
    return least;
}
/**
 * 2024 Ranged Attacks in Close Combat ("within 5 feet of an enemy who can see you and who doesn't have the Incapacitated
 * condition"): whether a creature hostile to `token` (tokensHostile), on its plane, not Incapacitated nor dead, stands within
 * 5 feet of it and sees it (tokenSees), what `attack.enemyNear` reads (documents/actor.mjs gives a ranged attack roll its
 * Disadvantage). A GM-hidden foe counts, as the rule does; `counts` leaves out a foe its caller may not tell of (the odds a
 * player sees). `footprints` gives a creature's space by Token id where its document is not where it stands (a mover
 * mid-step, whose document stays at its origin until its movement commits); its sight line is still read from its document.
 */
export function enemyNear(token, { footprints = {}, counts = () => true } = {}) {
    const scene = token?.parent;
    if (!token?.actor || !scene)
        return false;
    const conditions = WILDPATH.CONDITIONS ?? {};
    const grid = createFoundryV14TacticalGridAdapter({ scene: scene });
    const footprintOf = (each) => {
        if (footprints[each.id])
            return footprints[each.id];
        const result = grid.tokenToSpace(each);
        return result.ok ? result.footprint : null;
    };
    const at = footprintOf(token);
    if (!at)
        return false;
    return [...(scene.tokens ?? [])].some(foe => {
        if (!foe.actor || (foe.id === token.id) || !counts(foe) || deadCreature(foe.actor) || !tokensHostile(token, foe))
            return false;
        if ([...(foe.actor.statuses ?? [])].some(status => conditions[status]?.endsConcentration) || (planeOf(foe.actor) !== planeOf(token.actor)))
            return false;
        const there = footprintOf(foe);
        const distance = there ? feetApart(there, at, scene.grid?.distance) : NaN;
        return (distance <= 5) && tokenSees(scene, foe, token, { distance });
    });
}
/**
 * What a ranged attack's rules see of close combat, for both its own and a reaction's attack: `attack.enemyNear` (enemyNear)
 * and `attack.enemyNearIgnored`, whether its creature's rules lift close combat's Disadvantage for it (`enemyNear.ignored`
 * Modifiers above 0, by its Action's tags with its attack's type and statistic and its `item`'s own, as `cover.ignored` is
 * read). Nothing for another attack. `footprints` and `counts` as enemyNear reads them.
 */
export function closeCombatContext(token, { item = null, definition, ...near }) {
    if (definition?.attack?.type !== "ranged")
        return {};
    const tags = [...actionTags(definition), definition.attack.type, definition.attack.statistic]
        .filter(Boolean);
    return { enemyNear: enemyNear(token, near), enemyNearIgnored: Number(token?.actor?.getStatistic?.("enemyNear.ignored", { item, tags })?.totalModifier) > 0 };
}
/** `attack.longRange`: whether an attack `distance` feet away is beyond its Action's normal range (up to its long one). */
export function longRangeContext(definition, distance) {
    const feet = (range) => Number(range?.value) || 0;
    const { type, normal, long } = definition?.range ?? {};
    return ((type === "ranged") && (distance !== null) && (feet(long) > feet(normal)) && (distance > feet(normal))) ? { longRange: true } : {};
}
/**
 * What 2024 Underwater Combat makes of an attack with a weapon (`attack.weapon`, or a ranged one with a long range, as only a
 * stat block's own spear, bow or rock has; a spell, an Unarmed Strike or a creature's bite or ray is none) from where `token` stands (`environment.underwater`): `weaponUnderwater`, which limits it to its normal
 * range, and `hinderedUnderwater`, its Disadvantage (documents/actor.mjs): any ranged or thrown one, and a melee one
 * without a Swim Speed unless its weapon deals Piercing damage.
 * shortcut: a 2014 world gets the same rule; add its weapon lists (a crossbow is not hindered) when a table plays it.
 */
export function underwaterContext(token, definition) {
    const { attack, range } = definition ?? {};
    const shot = (attack?.type === "ranged") && (attack.statistic === "weapon") && (Number(range?.long?.value) > 0);
    if (!definition || !attack || !(attack.weapon || shot) || (environmentContext(token).environment?.underwater !== true))
        return {};
    const grants = token?.actor?.getGrantedMovement?.() ?? [];
    const free = (attack.type === "melee") && ((definition.damage?.some(part => part.damageType === "piercing") ?? false)
        || grants.some(({ mode, distance }) => (mode === "swim") && (Number(distance) > 0)));
    return { weaponUnderwater: true, ...(free ? {} : { hinderedUnderwater: true }) };
}
/**
 * What an Action's `requires` reads of where its Token stands: its light (sunlightContext: `inSunlight`, `inBrightLight`),
 * its place's tags (environmentContext: `environment.<tag>`), its enemies near (enemiesWithin), what conditions the creatures
 * there have from it (`holding.<status>`: holdingOf), how obscured it is (`obscured`: obscurityAt) and the least
 * cover it has from its foes (`coverFromFoes`), and `cramped` where it has no room to be a size larger (roomToGrow); none of them without a Token. The authority and the action bar both read it.
 */
export function placeContext(token) {
    const room = token ? roomToGrow(token, steppedSize(foundryTokenCreatureSize(token), 1).squares, { seen: other => !other.hidden }) : true;
    const obscured = obscurityAt(token);
    const cover = coverFromFoes(token);
    return { ...sunlightContext(token), ...environmentContext(token), ...(token ? { enemiesWithin: enemiesWithin(token), holding: holdingOf(token) } : {}), ...(obscured ? { obscured } : {}), ...(cover ? { coverFromFoes: cover } : {}),
        ...(room ? {} : { cramped: true }) };
}
/**
 * The conditions a creature can't be given, as facts (`{charmed: true}`): its `ConditionImmunity` rules, those that hold only
 * against some givers when `giver` is one.
 */
export function conditionImmunityFacts(actor, giver = null) {
    const immunities = actor?.getConditionImmunities?.(giver, { giving: true }) ?? [];
    return Object.fromEntries(immunities.map(condition => [condition, true]));
}
/** The place a Token stands in as a fact of it: `inSunlight`, `inBrightLight`, `environment.<tag>`, and its `light`: bright, dim, dark or magicalDarkness. */
function placeFacts(token) {
    if (!token)
        return {};
    const lit = sunlightContext(token);
    const at = lit.inBrightLight ? "bright" : lightAt(token);
    return { ...lit, light: (at === "light") ? "dim" : at, ...environmentContext(token) };
}
/**
 * What an attack's rules see of its two creatures beside its own numbers, for a declared attack and a reaction's alike:
 * `ownTurn` (it is the attacker's turn), `targetHostile` and `targetFriendly` (sides, a neutral creature neither until it
 * turns hostile), `targetImmune.<condition>` (what the attacker can't give it) and `targetPlace` (placeFacts).
 */
export function targetFacts(attackerToken, targetToken, { attacker = null, target = null, game } = {}) {
    return { ownTurn: Boolean(ownTurnCombat(attackerToken, game)),
        targetHostile: tokensHostile(attackerToken, targetToken, game),
        targetFriendly: alliedTokens(attackerToken, targetToken),
        targetImmune: conditionImmunityFacts(target, attacker), targetPlace: placeFacts(targetToken) };
}
/**
 * Whether a creature's Token fails a `targeting.eligible` predicate (Dreadful Glare: "If the target can see the mummy"; a
 * Vrock's screech: "that can hear it and that isn't a demon"), judged on what the Scene says of it: its statuses
 * (`conditions`), its creature data (`actor.system.details`: type, subtype), its stat block's name (`actor.name`: Pipes
 * of the Sewers' "a Swarm of Rats"), who controls it (`actor.system.companion.controllers`: "that isn't under another
 * creature's control" is none, `atMost` its `length` 0), its size (`size`: its Token's, as a push judges
 * it; a redirect's "a Small or Medium ally") and how many sizes larger than its source that is (`largerBy`), its ability
 * scores (`actor.system.abilities`), the level a dispellable summon was cast at (`summon.castLevel`, its Token's
 * summon flag; null for any other creature: Antimagic Field's "creatures summoned by ongoing spells" is `atLeast` 0),
 * its Speeds (`speeds.fly`, `speeds.swim`: the feet its rules grant each mode, before anything slows it, so a restrained
 * bird still has its Fly Speed; `speeds.walk` its walking Speed as it is now; a mode it has none of is absent),
 * and whether it sees `sourceToken` and is seen
 * by it (`seesSource`, `seenBySource`: tokenSees; `seesLitSource`: seeing a source that sheds its own light as it acts,
 * the Robe of Scintillating Colors), each sight worked out only when read. Read by the Foundry runtime (declared targets,
 * an area's creatures), lasting areas, automatic triggers and a redirect's candidates (redirectTokens); not by the pipeline,
 * whose candidates carry none of these. `damaged`: it is missing any Hit Points. `immune.<condition>`: a condition the
 * source can't give it. `fromSource.<condition>`: one it has from the source (Consume Memories: "Charmed or Grappled by the
 * aboleth"). `tokenId`: its Token; `feetTo.<Token id>`: how far it stands from another on its Scene. `ridesSource`: it rides the source (mountOf). `isSource`: it is the source;
 * `controlledBySource`, `summonedBySource`, `bondedToSource`: the source controls it, summoned it, or an effect ties them (related-creatures `bonded`). `hostile`: it and the source are enemies (tokensHostile: a neutral one once it has turned). `place`: where it stands (placeFacts: `place.light`, `place.environment.water`).
 */
export function ineligibleTarget(predicate, token, sourceToken) {
    if (!predicate)
        return false;
    const scene = token?.parent ?? sourceToken?.parent;
    const sourceUuid = sourceToken?.actor?.uuid ?? null;
    const facts = { conditions: [...(token?.actor?.statuses ?? [])], actor: { name: token?.actor?.name ?? "",
            // Its Items, so `wearing`, `itemCount` and `hasFeature` read; none without an Actor.
            items: token?.actor?.items ?? [],
            // Its tools, so `{proficientTool: ...}` reads.
            getProficiencies: (domains) => token?.actor?.getProficiencies?.(domains) ?? [],
            // Its languages and the creatures around it, for `knowsLanguage` and `creatureCount`.
            getGrantedLanguages: () => token?.actor?.getGrantedLanguages?.() ?? [],
            countCreatures: (filter) => countCreatures(token, filter),
            system: { skills: token?.actor?.system?.skills ?? {}, details: token?.actor?.system?.details ?? {}, abilities: token?.actor?.system?.abilities ?? {}, training: token?.actor?.system?.training ?? {}, companion: { controllers: [...(token?.actor?.system?.companion?.controllers ?? [])] },
                // Its Hit Points, so `{bloodied: true}` reads (Preserve Life's Bloodied creatures).
                resources: { health: token?.actor?.system?.resources?.health ?? {} } } },
        // Missing any Hit Points ("a creature that is hurt").
        get damaged() {
            const health = token?.actor?.system?.resources?.health;
            return Number.isFinite(Number(health?.value)) && (Number(health.value) < Number(health.max));
        },
        get immune() { return conditionImmunityFacts(token?.actor, sourceToken?.actor ?? null); },
        get fromSource() {
            return sourceToken?.actor ? conditionsFrom(token?.actor, sourceToken.actor) : {};
        },
        tokenId: token?.id ?? null,
        get feetTo() {
            return Object.fromEntries([...(scene?.tokens ?? [])]
                .map(other => [other.id, tokenDistance(token, other)]));
        },
        get hostile() { return tokensHostile(sourceToken, token); },
        get place() { return placeFacts(token); },
        summon: { castLevel: token?.flags?.wildpath?.summon?.castLevel ?? null },
        // How many sizes larger than its source it is.
        get largerBy() {
            const rank = (of) => CREATURE_SIZE_ORDER.indexOf(foundryTokenCreatureSize(of));
            return rank(token) - rank(sourceToken);
        },
        get size() { return foundryTokenCreatureSize(token); },
        get speeds() { return movementSpeeds(Number(token?.actor?.system?.resources?.movement?.max) || 0, token?.actor?.getGrantedMovement?.() ?? []); },
        get seesSource() { return tokenSees(scene, token, sourceToken); },
        get seesLitSource() { return tokenSees(scene, token, sourceToken, { lit: true }); },
        get seenBySource() { return tokenSees(scene, sourceToken, token); },
        get isSource() { return Boolean(sourceToken?.actor) && (token?.actor === sourceToken.actor); },
        get controlledBySource() { return Boolean(sourceUuid) && (token?.actor?.system?.companion?.controllers ?? []).includes(sourceUuid); },
        get summonedBySource() { return Boolean(sourceUuid) && ((summonerFromToken(token))?.uuid === sourceUuid); },
        get bondedToSource() {
            return Boolean(sourceUuid && token?.actor) && relatedCreatures("bonded", { actor: token.actor })
                .some(other => other.uuid === sourceUuid);
        },
        get ridesSource() { return Boolean(sourceToken) && (mountOf(token)?.id === sourceToken.id); } };
    return !evaluatePredicate(predicate, facts).ok;
}
/** A key that changes when its creature's senses or plane do (its Token's vision is then prepared again, and who sees it). */
export function sensesKey(token) {
    const system = token.actor?.system;
    return JSON.stringify([system?.senses ?? null, system?.limitedSenses ?? null, system?.unseenBy ?? null, system?.light ?? null, planeOf(token.actor)]);
}
/**
 * Its creature's light on its Token (a lit Torch): the Token's own light, unless its creature's is brighter (by its dim
 * radius). Prepared, never stored, so putting the Torch out gives the Token its own light back.
 */
export function applyLightToToken(token) {
    const light = token.actor?.system?.light;
    if (!light || !token.light || ((Number(token.light.dim) || 0) >= light.dim))
        return;
    Object.assign(token.light, { bright: light.bright, dim: light.dim, ...(light.angle ? { angle: light.angle } : {}) });
}
/**
 * Blindsight (2024): perceives within its range without sight, so Blinded does not stop it and the Invisible do not
 * hide from it; walls still block it; darkness does not. Registered as `CONFIG.Canvas.detectionModes.blindsight`.
 */
export function registerBlindsight(config, foundryApi) {
    const perception = foundryApi.canvas?.perception;
    const Base = perception?.DetectionMode;
    const canvas = config.Canvas;
    const other = Base?.DETECTION_TYPES?.OTHER;
    if (!Base || !canvas?.detectionModes || (other === undefined))
        return;
    const special = config.specialStatusEffects ?? {};
    class DetectionModeBlindsight extends Base {
        _canDetect(visionSource, target) {
            const burrow = special.BURROW ?? "burrow";
            if (visionSource.object?.document?.hasStatusEffect?.(burrow))
                return false;
            return !target?.document?.hasStatusEffect?.(burrow);
        }
    }
    canvas.detectionModes.blindsight = new DetectionModeBlindsight({ id: "blindsight", label: "WILDPATH.SENSES.blindsight",
        type: other, walls: true, angle: false });
}
/** Whether a creature on `scene` is seen or not by what it or its viewer has now (its `limitedSenses`, `unseenBy`): any creature's change may show or hide a Token. */
export const sightJudged = (scene) => [...(scene?.tokens ?? [])].some(({ actor }) => actor?.system?.limitedSenses?.length || actor?.system?.unseenBy?.length);
/**
 * The detection modes of senses that notice only some creatures (LIMITED_MODES), after Blindsight's: each its sense's own
 * mode, asked only of a creature that sense of its creature's notices (senseRange), out to its range.
 * shortcut: one that is sight is still blinded inside magical Darkness on the canvas (the rules let it see); upgrade with a
 * vision source of its own.
 */
export function registerLimitedSenses(config) {
    const modes = config.Canvas?.detectionModes;
    for (const [sense, id] of Object.entries(LIMITED_MODES)) {
        const like = modes?.[id];
        if (!modes || !like)
            continue;
        const Base = like.constructor;
        class DetectionModeLimited extends Base {
            testVisibility(source, mode, tested) {
                const range = Math.min(senseRange(source.object?.document?.actor, tested.object?.document?.actor, sense), Number(mode.range) || 0);
                return (range > 0) && super.testVisibility(source, { ...mode, range }, tested);
            }
        }
        modes[`${id}Of`] = new DetectionModeLimited({ id: `${id}Of`, label: like.label, type: like.type, walls: like.walls, angle: like.angle });
    }
}
