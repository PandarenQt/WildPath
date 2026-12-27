/**
 * A change of size (2024 Enlarge/Reduce: one size larger or smaller). A creature's size is its Token's squares, so the
 * active GM resizes its Tokens when the `size` Modifiers on it change (their total is the steps), and gives them back
 * their own size, kept in `flags.wildpath.ownSize`, when those end. One square is Small or Medium, so the Token says which
 * in `flags.wildpath.size` meanwhile, and a Token that already did (what an ooze split into) counts from it.
 */

import {creatureTokens} from "./foundry-v14-creature-tokens.mjs";

interface SizedToken {
  id: string; width: number; height: number; flags?: {wildpath?: {ownSize?: {width: number; height: number; size?: string} | null; size?: string | null}};
  update(data: Record<string, unknown>, operation?: Record<string, unknown>): Promise<unknown>;
}
interface SizedActor {
  isToken?: boolean; token?: SizedToken | null; items?: Iterable<{type?: string; system?: {size?: string}}>;
  getStatistic?(domain: string[]): {totalModifier?: number} | null;
  getDependentTokens?(options: {linked?: boolean; concreteOnly?: boolean}): SizedToken[];
}

const SIZES = ["tiny", "small", "medium", "large", "huge", "gargantuan"];
const SQUARES = [0.5, 1, 1, 2, 3, 4];

/**
 * The squares of a creature `steps` sizes from its own: its species' size when it has one (a Small one enlarged is
 * Medium, still 1 square), otherwise its Token's (1 square reads as Medium).
 */
export function resizedSquares(squares: number, steps: number, size: string | null = null) {
  return steppedSize(sizeName(squares, size), steps).squares;
}

/** Its size by name: `size` when it is one, else by its squares. */
const sizeName = (squares: number, size: string | null) => (SIZES.includes(String(size)) ? String(size)
  : SIZES[(squares <= 0.5) ? 0 : ((squares <= 1) ? 2 : Math.min(Math.round(squares) + 1, 5))]!);

/** The size `steps` from `size`, never past Tiny or Gargantuan, and its squares (an ooze split from a Large one is Medium). */
export function steppedSize(size: string, steps: number) {
  const at = Math.min(Math.max(SIZES.indexOf(size) + steps, 0), SIZES.length - 1);
  return {size: SIZES[at]!, squares: SQUARES[at]!};
}

export function createFoundryTokenSize({game}: {game: {users?: {activeGM?: {id?: string} | null}; user?: {id?: string}}}) {
  const isActiveGM = () => Boolean(game.user?.id) && (game.users?.activeGM?.id === game.user?.id);

  /** An effect on a creature arrived, changed or ended: its Tokens take the size its `size` Modifiers give it. */
  async function onEffectChanged(effect: {parent?: unknown}) {
    const actor = effect.parent as SizedActor | null;
    if ( !isActiveGM() || !actor?.getStatistic ) return;
    const steps = Math.trunc(Number(actor.getStatistic(["size"])?.totalModifier) || 0);
    const species = [...(actor.items ?? [])].find(item => item.type === "species")?.system?.size ?? null;
    const tokens = creatureTokens(actor);
    for ( const token of tokens ) {
      const own = token.flags?.wildpath?.ownSize 
        ?? {width: token.width, height: token.height, ...(token.flags?.wildpath?.size ? {size: token.flags.wildpath.size} : {})};
      const sized = steps ? steppedSize(sizeName(Math.max(own.width, own.height), species ?? own.size ?? null), steps) : null;
      const target = sized ? {width: sized.squares, height: sized.squares} : {width: own.width, height: own.height};
      const size = sized?.size ?? own.size ?? null;
      if ( (token.width === target.width) && (token.height === target.height) && ((token.flags?.wildpath?.size ?? null) === size) ) continue;
      // A resize in place, not a move: an unmeasured displacement, which the movement authority approves as a resize.
      await token.update({...target, "flags.wildpath.ownSize": sized ? own : null, "flags.wildpath.size": size}, {animate: false,
        movement: {[token.id]: {waypoints: [{...target, action: "displace"}], showRuler: false}}});
    }
  }

  return {onEffectChanged};
}
