/**
 * How far a creature jumps in one move of Foundry's `jump` action (movement-paths.md, "Jumping"). A long jump goes as many
 * feet as its Might score after 10 feet on foot in the same turn right before it, half as many without. Rules change that
 * through a statistic, by Modifiers on its domains:
 * - `jump.distance`: feet more; `jump.multiplier`: a factor (2: doubled);
 * - `jump.agility` above 0: its Agility score when that is higher; `jump.standing` above 0: no run-up needed;
 * - `jump.leap`: once a turn, one jump of up to that many feet spends no more than 10 feet of movement (the 2024 Jump).
 * The run-up and an earlier leap are read from the Token's `movementHistory`, which Foundry clears as its turn starts.
 * shortcut: a high jump and landing in Difficult Terrain are not judged; upgrade with an Action that picks its landing.
 */
const RUN_UP = 10;
/** The movement a leap (`jump.leap`) spends at most, in feet. */
const LEAP_COST = 10;
/** How far `actor` jumps, or null for one without a Might score. */
export function jumpDistance(actor) {
    const values = (domain) => (actor?.getStatistic?.([domain])?.applied ?? [])
        .filter(({ domains }) => [...(domains ?? [])].includes(domain)).map(({ value }) => Number(value) || 0);
    const total = (domain) => values(domain).reduce((sum, value) => sum + value, 0);
    const score = (ability) => Number(actor?.system?.abilities?.[ability]?.value);
    const might = score("might");
    if (!Number.isFinite(might))
        return null;
    const base = (total("jump.agility") > 0) ? Math.max(might, score("agility") || 0) : might;
    const running = Math.max((base + total("jump.distance")) * values("jump.multiplier").reduce((product, value) => product * value, 1), 0);
    return { running, standing: (total("jump.standing") > 0) ? running : running / 2, leap: Math.max(0, ...values("jump.leap")) };
}
/**
 * What `token`'s move from `origin` through `waypoints` makes of its jumps; null for a move with none, or a Prone creature's
 * (it crawls). `chain`: the ids of the moves this one goes on from (Foundry splits a drag at its waypoints), so a jump cut
 * in two by one is still one jump.
 */
export function jumpCheck(token, { origin, waypoints, chain = [] }) {
    const grid = token.parent?.grid;
    if (!waypoints.some(({ action }) => action === "jump") || token.actor?.statuses?.has("prone") || !grid?.measurePath)
        return null;
    const reach = jumpDistance(token.actor);
    if (!reach)
        return null;
    const history = token.movementHistory ?? [];
    const last = history.at(-1);
    // A Token moved without a record (the GM's undo, a teleport) has no run-up.
    const recorded = (last && (last.x === origin.x) && (last.y === origin.y)) ? history : [];
    const steps = [...recorded.slice(1).map((to, index) => ({ from: recorded[index], to, mine: false, move: to.movementId ?? "" })),
        ...waypoints.map((to, index) => ({ from: waypoints[index - 1] ?? origin, to, mine: true, move: "" }))]
        .map(step => (chain?.includes(step.move) ? { ...step, move: "" } : step));
    const jumps = [];
    let [run, start, current, move] = [0, 0, null, ""];
    for (const step of steps) {
        const { distance, spaces = Math.round(distance / (grid.distance || 5)) } = grid.measurePath([step.from, step.to]);
        if (step.to.action === "jump") {
            if (!current || (move !== step.move)) {
                current = { feet: 0, run, mine: false, own: 0, spaces: 0, start };
                jumps.push(current);
                run = 0;
            }
            current.feet += distance;
            current.mine ||= step.mine;
            if (step.mine) {
                current.own += distance;
                current.spaces += spaces;
            }
        }
        else {
            current = null;
            run = ((step.to.action ?? "walk") === "walk") ? run + distance : 0;
        }
        if (step.mine)
            start += spaces;
        move = step.move;
    }
    const limitOf = ({ run: runUp }) => (runUp >= RUN_UP) ? reach.running : reach.standing;
    // One jump a turn is the leap: the first that needed or gained by it. shortcut: a longer one made before the leap was
    // gained this turn counts as it.
    const leap = reach.leap ? jumps.find(jump => (jump.feet > LEAP_COST) && (jump.feet <= reach.leap)) ?? null : null;
    const far = jumps.find(jump => jump.mine && (jump !== leap) && (jump.feet > limitOf(jump) + 1e-6));
    // Of the feet it costs, those an earlier part of the same jump did not pay.
    const paid = leap?.mine ? Math.max(LEAP_COST - (leap.feet - leap.own), 0) : 0;
    const freeFrom = leap?.mine ? leap.start + Math.ceil(paid / (grid.distance || 5)) : Infinity;
    const end = leap ? leap.start + leap.spaces : 0;
    return { tooFar: far ? { feet: far.feet, limit: limitOf(far) } : null,
        free: index => (index >= freeFrom) && (index < end),
        saved: leap?.mine ? Math.max(leap.own - paid, 0) : 0 };
}
