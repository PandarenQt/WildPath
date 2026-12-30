import { goNext, stillToAct, turnFrames, turnGroup } from "../adapters/foundry-v14-turn-groups.mjs";
import { heldTurn } from "./combat.mjs";
import { viewsWithConcentrations } from "./effect-views.mjs";
/** What the creature whose turn it is has not spent, for the End Turn button: its Action, Bonus Action and movement (feet). */
export function unspentOnTurn(actor) {
    const left = (id) => Math.max(Number(actor?.system?.resources?.[id]?.value) || 0, 0);
    return { action: left("action"), bonus: left("bonus"), movement: left("movement") };
}
/**
 * A name as its first words and the short mark at its end that tells it from others of its kind ("Goblin Warrior" and "(2)",
 * "Guard" and "B"), so a narrow tile can cut the one and keep the other. No mark: "".
 */
export function nameParts(name) {
    const [, stem = name, mark = ""] = /^(.*\S)\s+(\(?#?(?:\d+|\p{L}{1,2})\)?)$/u.exec(name) ?? [];
    return { stem, mark };
}
/**
 * The first words each stem shares with another ("Goblin" of "Goblin Warrior" beside "Goblin Archer"), which a narrow tile drops
 * before the words that tell them apart. "" where nothing is shared, or where another's name would then read the same.
 */
export function sharedLeads(stems) {
    const names = [...new Set(stems)].map(stem => ({ stem, words: stem.split(" ") }));
    const parts = new Map(names.map(({ stem, words }) => {
        const shared = names.filter(other => other.stem !== stem).map(other => words.findIndex((word, index) => word !== other.words[index]))
            .map(differs => ((differs < 0) ? words.length : differs));
        const count = Math.min(Math.max(0, ...shared), words.length - 1);
        return [stem, { lead: words.slice(0, count).join(" "), rest: words.slice(count).join(" ") }];
    }));
    const rests = [...parts.values()].map(({ rest }) => rest);
    return stems.map(stem => {
        const { lead, rest } = parts.get(stem);
        return (rests.filter(other => other === rest).length > 1) ? "" : lead;
    });
}
/**
 * What End Turn's tooltip adds in a group (shared turns): the names of this user's creatures in it whose turns are still to
 * come or waiting (`still`), and of the creature after the running one (`next`), as this user sees the order. Null outside a group.
 */
function groupRecap(combat, seen, sharedFor) {
    const { combatant } = combat;
    const group = (combatant ? turnGroup(combat.turns, combatant, sharedFor) : []);
    if (group.length < 2)
        return null;
    const nameOf = ({ id, name }) => name ?? id;
    const at = seen.indexOf(combatant);
    const next = [...seen.slice(at + 1), ...seen.slice(0, at)].find(entry => !(combat.settings?.skipDefeated && entry.isDefeated));
    return { still: group.slice(group.indexOf(combatant) + 1).filter(entry => sharedFor.isGM || (entry.actor?.isOwner === true)).map(nameOf),
        next: next ? nameOf(next) : null };
}
export function combatCarouselContext({ combat, isGM = false, conditions = [], sharedFor = null, user = sharedFor, concentrationsOf = () => [] }) {
    // A combat not begun (round 0, no turn) shows its first round and creature.
    const current = Math.min(combat.turn ?? 0, combat.turns.length - 1);
    // Each side's frame, over the turns this user sees; with shared turns on (`sharedFor`), who may go next too.
    const seen = combat.turns.filter(combatant => isGM || !(combatant.hidden || (combatant.visible === false)));
    const frames = user ? turnFrames(seen, user) : null;
    const turns = combat.turns.flatMap((combatant, index) => {
        if (!seen.includes(combatant))
            return [];
        const actor = combatant.actor ?? null;
        const health = actor?.system?.resources?.health;
        const owned = isGM || (actor?.isOwner === true);
        return [{
                id: combatant.id,
                name: combatant.name ?? combatant.id,
                ...nameParts(combatant.name ?? combatant.id),
                img: combatant.img ?? null,
                active: index === current,
                defeated: !!combatant.defeated,
                hidden: !!combatant.hidden,
                frame: frames?.get(combatant.id) ?? null,
                canGoNext: sharedFor ? (goNext(combat, combatant.id, sharedFor) !== null) : false,
                canGoNow: sharedFor ? (goNext(combat, combatant.id, sharedFor, { now: true }) !== null) : false,
                // Its turn began, and an ally took over: it goes on after.
                waiting: (index !== current) && heldTurn(combatant, combat.round),
                // By its own turn's record too, not its place alone: one that joined ahead of the current turn has not acted. Nor has one
                // after it whose turn comes again, as when the GM steps the order back.
                acted: (index < current) && !combatant.defeated && !stillToAct(combatant, combat.round),
                health: owned && health && Number(health.max) > 0 ? { value: Number(health.value) || 0, max: Number(health.max),
                    percent: Math.round(Math.min(Math.max((Number(health.value) || 0) / Number(health.max), 0), 1) * 100) } : null,
                conditions: viewsWithConcentrations(actor?.effects ?? [], conditions, actor ? concentrationsOf(actor) : [])
            }];
    });
    // Of the names this user sees: a name cut short for a hidden creature would tell a player it is there.
    const leads = sharedLeads(turns.map(turn => turn.stem));
    return {
        round: Math.max(Number(combat.round) || 1, 1),
        // The GM, or whoever owns the creature whose turn it is, may end the turn (Foundry's own rule for nextTurn).
        canAdvance: isGM || (combat.combatant?.isOwner === true),
        unspent: unspentOnTurn(combat.combatant?.actor),
        recap: sharedFor ? groupRecap(combat, seen, sharedFor) : null,
        turns: turns.map((turn, index) => ({ ...turn, lead: leads[index], stem: turn.stem.slice(leads[index].length).trimStart() }))
    };
}
