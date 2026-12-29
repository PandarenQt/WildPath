/**
 * Levels of a leveled condition (Exhaustion) that another effect owes (`metadata.owedTo` on the row that gives them): a rest
 * leaves them, and they go when that effect ends. Kept on the leveled condition's own effect,
 * `flags.wildpath.owedLevels: [{to, levels}]`, so they are taken back or rolled back with it.
 * shortcut: levels something else takes off count as nobody's own, so a level given for another reason after that may go
 * with the owing effect; note who took what if that shows in play.
 */

/** What an effect is known by: a condition's type, a custom effect's status id. */
export const owerKey = effect => ((effect?.type === "condition") ? effect.system?.type : effect?.flags?.wildpath?.conditionEffect?.conditionId) ?? null;

const owedOf = effect => effect?.flags?.wildpath?.owedLevels ?? [];

/** The list with `levels` more owed to `to`. */
export function withOwed(effect, to, levels) {
  const was = owedOf(effect);
  const own = was.find(entry => entry.to === to)?.levels ?? 0;
  return [...was.filter(entry => entry.to !== to), {to, levels: own + levels}];
}

/** How many of a leveled condition's levels effects still on its creature owe. */
export function owedLevels(condition, effects) {
  const present = new Set([...(effects ?? [])].map(owerKey));
  return owedOf(condition).filter(({to}) => present.has(to)).reduce((sum, {levels}) => sum + levels, 0);
}

/**
 * An effect ended (on the active GM): the levels it owed go with it, unless another of its kind is still there. Not one that
 * was moved, replaced or taken back (`{wildpath: {ended: false}}`), which is no ending.
 */
export function endOwedLevels(effect, options, {game=globalThis.game}={}) {
  settled = settled.catch(() => {}).then(() => endOwed(effect, options, game));
  return settled;
}

// One ending at a time, and a rest that ends such an effect waits for it: each reads the level, then writes it.
// shortcut: a rest a player's client takes does not wait for the GM's; route it to the GM if a level is ever kept.
let settled = Promise.resolve();
export const owedSettled = () => settled.catch(() => {});

async function endOwed(effect, options, game) {
  const actor = effect?.parent;
  const key = owerKey(effect);
  if ( !key || !actor?.effects || (options?.wildpath?.ended === false) || !game?.user?.id || (game.users?.activeGM?.id !== game.user.id)
    || [...actor.effects].some(other => (other.id !== effect.id) && (owerKey(other) === key)) ) return;
  for ( const condition of [...actor.effects] ) {
    const levels = owedOf(condition).find(({to}) => to === key)?.levels;
    if ( !levels ) continue;
    await condition.setFlag("wildpath", "owedLevels", owedOf(condition).filter(({to}) => to !== key));
    await actor.toggleCondition(condition.system.type, {levels: -levels});
  }
}
