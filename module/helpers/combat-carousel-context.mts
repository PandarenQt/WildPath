import {activeEffectViews} from "./effect-views.mjs";

/**
 * What the in-play combat carousel shows (M6): the combat's turn order, each creature's portrait and active conditions, and its health only to those who own it. A hidden combatant shows to
 * the GM alone. Health and conditions come from each combatant's own Token creature, so unlinked Tokens of one
 * Actor stay apart.
 */

interface ConditionDefinition {id: string; name: string; img: string; stacking?: boolean}
interface CarouselActor {
  isOwner?: boolean;
  effects?: Iterable<{system?: {type?: string; level?: number}; disabled?: boolean}>;
  system?: {resources?: Partial<Record<"health" | "action" | "bonus" | "movement", {value?: number; max?: number}>>};
}
interface CarouselCombatant {
  id: string; name?: string; img?: string | null; actorId?: string | null; tokenId?: string | null; sceneId?: string | null;
  initiative?: number | null; defeated?: boolean; hidden?: boolean; isOwner?: boolean; actor?: CarouselActor | null;
}
interface CarouselCombat {id: string; round: number; turn: number | null; turns: readonly CarouselCombatant[]; combatant?: CarouselCombatant | null}

/** What the creature whose turn it is has not spent, for the End Turn button: its Action, Bonus Action and movement (feet). */
export function unspentOnTurn(actor: CarouselActor | null | undefined) {
  const left = (id: "action" | "bonus" | "movement") => Math.max(Number(actor?.system?.resources?.[id]?.value) || 0, 0);
  return {action: left("action"), bonus: left("bonus"), movement: left("movement")};
}

/**
 * A name as its first words and the short mark at its end that tells it from others of its kind ("Goblin Warrior" and "(2)",
 * "Guard" and "B"), so a narrow tile can cut the one and keep the other. No mark: "".
 */
export function nameParts(name: string) {
  const [, stem=name, mark=""] = /^(.*\S)\s+(\(?#?(?:\d+|\p{L}{1,2})\)?)$/u.exec(name) ?? [];
  return {stem, mark};
}

export function combatCarouselContext({combat, isGM=false, conditions=[]}: {combat: CarouselCombat; isGM?: boolean;
  conditions?: readonly ConditionDefinition[]}) {
  // A combat not begun (round 0, no turn) shows its first round and creature.
  const current = Math.min(combat.turn ?? 0, combat.turns.length - 1);
  return {
    round: Math.max(Number(combat.round) || 1, 1),
    // The GM, or whoever owns the creature whose turn it is, may end the turn (Foundry's own rule for nextTurn).
    canAdvance: isGM || (combat.combatant?.isOwner === true),
    unspent: unspentOnTurn(combat.combatant?.actor),
    turns: combat.turns.flatMap((combatant, index) => {
      if ( combatant.hidden && !isGM ) return [];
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
        health: owned && health && Number(health.max) > 0 ? {value: Number(health.value) || 0, max: Number(health.max),
          percent: Math.round(Math.min(Math.max((Number(health.value) || 0) / Number(health.max), 0), 1) * 100)} : null,
        conditions: activeEffectViews(actor?.effects ?? [], conditions)
      }];
    })
  };
}
