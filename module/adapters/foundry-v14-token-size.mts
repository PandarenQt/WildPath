/**
 * A change of size (2024 Enlarge/Reduce: one size larger or smaller). A creature's size is its Token's squares, so the
 * active GM resizes its Tokens when the `size` Modifiers on it change (their total is the steps), and gives them back
 * their own size, kept in `flags.wildpath.ownSize`, when those end. One square is Small or Medium, so the Token says which
 * in `flags.wildpath.size` meanwhile, and a Token that already did (what an ooze split into) counts from it.
 *
 * It never grows into another creature's space: it moves over as far as it must, its own space still within it
 * (roomToGrow), and with no room it "attains the maximum possible size in the space available" (Enlarge).
 * shortcut: one that had no room grows only when an effect on it next changes, not as the space clears.
 */

import {CREATURE_SIZE_ORDER} from "../helpers/grid-footprints.mjs";
import {creatureTokens} from "./foundry-v14-creature-tokens.mjs";
import {roomToGrow} from "./foundry-v14-occupancy.mjs";
import {blink} from "./foundry-v14-teleport.mjs";

interface SizedToken {
  id: string; x?: number; y?: number; width: number; height: number; flags?: {wildpath?: {ownSize?: {width: number; height: number; size?: string} | null; size?: string | null}};
  update(data: Record<string, unknown>, operation?: Record<string, unknown>): Promise<unknown>;
}
interface SizedActor {
  isToken?: boolean; token?: SizedToken | null; items?: Iterable<{type?: string; system?: {size?: string}}>;
  getStatistic?(domain: string[]): {totalModifier?: number} | null;
  getDependentTokens?(options: {linked?: boolean; concreteOnly?: boolean}): SizedToken[];
}

const SIZES: readonly string[] = CREATURE_SIZE_ORDER;
const SQUARES = [0.5, 1, 1, 2, 3, 4];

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
      const stepped = (by: number) => by ? steppedSize(sizeName(Math.max(own.width, own.height), species ?? own.size ?? null), by) : null;
      let sized = stepped(steps), place: {x: number; y: number} | null = null;
      for ( let by = steps; sized && (by > 0) && (sized.squares > token.width); sized = stepped(--by) ) {
        // One the GM hides gives way only when nothing else would leave room: its place is not told by a refusal.
        place = roomToGrow(token as never, sized.squares) ?? roomToGrow(token as never, sized.squares, {seen: other => !other.hidden});
        if ( place ) break;
      }
      const target = sized ? {width: sized.squares, height: sized.squares} : {width: own.width, height: own.height};
      const size = sized?.size ?? own.size ?? null;
      if ( (token.width === target.width) && (token.height === target.height) && ((token.flags?.wildpath?.size ?? null) === size) ) continue;
      // Moved over first, as the movement authority takes no move and resize in one; no move of its own, nor a shove, which
      // would shake its rider off.
      if ( place && ((place.x !== (token.x ?? 0)) || (place.y !== (token.y ?? 0))) ) await blink(token, place);
      // A resize in place, not a move: an unmeasured displacement, which the movement authority approves as a resize.
      await token.update({...target, "flags.wildpath.ownSize": sized ? own : null, "flags.wildpath.size": size}, {animate: false,
        movement: {[token.id]: {waypoints: [{...target, action: "displace"}], showRuler: false}}});
    }
  }

  return {onEffectChanged};
}
