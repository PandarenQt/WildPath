/**
 * What a weapon can be dipped in (Baldur's Gate 3's Dip, the `dipWeapons` world setting: common-actions.mts), by the damage
 * it then adds. Within 10 feet of the Token:
 * - a lasting area with `persistence.dip` (a damage type, or false for none); without it, one whose triggers deal fire or
 *   poison damage. One hidden from players is none, so the button never gives it away;
 * - a creature with a condition that has `dip` (Burning) or an effect with `metadata.dip`, itself included;
 * - its own equipped gear with `system.dip` (a lit torch, an open vial).
 */
import { areaHiddenFromPlayers, areasWithin } from "./foundry-v14-persistent-areas.mjs";
import { tokenDistance } from "./foundry-v14-auras.mjs";
import { WILDPATH } from "../config.mjs";
const REACH = 10;
const { CONDITIONS, DIPS } = WILDPATH;
function areaDips({ dip, triggers }) {
    if (dip != null)
        return dip ? [dip] : [];
    return (triggers ?? []).flatMap(({ action }) => action?.damage ?? []).map(({ damageType }) => String(damageType)).filter(type => Object.hasOwn(DIPS, type));
}
/** The damage types `token`'s creature can dip a weapon in now, each once. */
export function dipsNear(token) {
    if (!token?.parent)
        return [];
    const areas = areasWithin(token, REACH).filter(area => !areaHiddenFromPlayers(area)).flatMap(({ flag }) => areaDips(flag.persistence));
    const creatures = [...(token.parent.tokens ?? [])].filter(other => (other === token)
        || (!other.hidden && ((tokenDistance(token, other) ?? Infinity) <= REACH)));
    const burning = creatures.flatMap(({ actor }) => [...(actor?.effects ?? [])]).filter(effect => !effect.disabled)
        .flatMap(effect => effect.flags?.wildpath?.conditionEffect?.metadata?.dip ?? CONDITIONS[effect.system?.type ?? ""]?.dip ?? []);
    const gear = [...(token.actor?.items ?? [])].filter(item => (item.type === "gear") && item.system?.active).flatMap(item => item.system.dip || []);
    return [...new Set([...areas, ...burning, ...gear])];
}
