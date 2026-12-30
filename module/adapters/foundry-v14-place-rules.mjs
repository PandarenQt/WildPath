/**
 * Rules of a place or a fight (Q172 (j)): a Scene, a Region or a combat carries RuleElements and Triggers of its own that
 * count for every creature there, `flags.wildpath.rules`: `{name, ruleElements, side?, except?}`. `side` ("friendly", "hostile") keeps
 * them to one side (sideOf). `except` is a predicate judged on each creature; one it holds for is left out. A Scene's are for every creature with its Token on it, a Region's for those
 * standing in it (by their center, within its elevation, as environmentContext), a combat's for its combatants, with or
 * without a map. A creature with several Tokens is where creatureToken says. Only the GM writes them (place-rules.mts).
 * Actor#placeOwners reads them as one more owner of its rules; refreshPlaceRules (the runtime) prepares a creature again
 * when what it stands under changes.
 */
import { combatOf, creatureToken } from "./foundry-v14-creature-tokens.mjs";
import { standingPoint } from "./foundry-v14-sunlight.mjs";
import { evaluatePredicate } from "../helpers/predicates.mjs";
/** The sides a place's rules may be kept to. */
export const PLACE_SIDES = ["friendly", "hostile"];
/** Whether a Scene, Region or combat carries rules. */
export const carriesRules = (document) => Boolean(document?.flags?.wildpath?.rules?.ruleElements?.length);
/** The side a creature is on: a player's is friendly, any other as its Token's disposition says (its prototype's without one); null for neither. */
export function sideOf(actor, token) {
    const disposition = (token ?? actor.prototypeToken)?.disposition;
    return (actor.hasPlayerOwner || (disposition === 1)) ? "friendly" : (disposition === -1) ? "hostile" : null;
}
/** The rule owners (`{ruleElements, source}`) `actor` has from where it stands and the fight it is in. */
export function placeRules(actor) {
    const { game } = globalThis;
    // While the world loads its Scenes are not there yet: refreshPlaceRules looks again once they are.
    if (!game?.scenes)
        return [];
    const token = creatureToken(actor);
    const scene = token?.parent;
    const places = [scene];
    const ruled = [...(scene?.regions ?? [])].filter(carriesRules);
    if (token && ruled.length) {
        const point = standingPoint(token, Number(scene.grid?.size) || 100);
        places.push(...ruled.filter(region => region.testPoint?.(point)));
    }
    // A combatant added without a Token is its Actor alone.
    places.push(token ? combatOf(token, game)
        : !actor.isToken ? [...(game.combats ?? [])].find(combat => [...(combat.combatants ?? [])].some(entry => !entry.tokenId && (entry.actorId === actor.id))) : null);
    return places.flatMap(place => {
        const rules = carriesRules(place) ? place.flags.wildpath.rules : null;
        if (!rules || (rules.side && (rules.side !== sideOf(actor, token))) || (rules.except && evaluatePredicate(rules.except, { actor, actorSystem: actor.system, conditions: [...(actor.statuses ?? [])] }).ok))
            return [];
        return [{ ruleElements: rules.ruleElements, source: { type: "rule", uuid: null, id: place.id, name: rules.name ?? "" } }];
    });
}
