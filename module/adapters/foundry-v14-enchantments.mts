/**
 * Item enchantments (an Artificer's infusions, Tasha's): an Action with `enchant` puts an effect on the Item its creature
 * picked (`enchant.choiceId`). The effect transfers to whoever holds the Item: its rules count while the Item is
 * equipped (and attuned when it or its binding needs it: itemEffectSuppressed), and `{{host}}` in them is that Item
 * (`hostedRules`: an infused weapon's `weapon:{{host}}` attacks). Each names its creator and key
 * (`flags.wildpath.enchantment`); the same key on that Item is replaced, and past `limit` with that key the creator's
 * oldest ends, wherever its Item now is. An effect may also give the Item's holder Actions (`grantedActions`: Item data,
 * effectGrantedItems) and drop rules of the Item's own (`dropsRules`: keptItemRules), both kept on the binding's flag, and
 * be lost on its Item's hit (`lostOnHit`: a magic piece of ammunition, ended by a hit from its stack: foundry-v14-ammunition).
 */

import {sourceTags} from "../helpers/effect-sources.mjs";
import {evaluateValueExpression} from "../helpers/value-expressions.mjs";
import {weaponForms} from "../helpers/combat-statistics.mjs";
import {feetApart} from "../helpers/grid-footprints.mjs";
import {createFoundryV14TacticalGridAdapter} from "./foundry-v14-tactical-grid-adapter.mjs";
import {holds, planeOf, worthBuilding} from "./foundry-v14-creature-tokens.mjs";

type Data = Record<string, any>;

/** One of an enchantment's effects, for a range of its creator's class level (Enhanced Weapon +1, then +2 from 10). */
export interface EnchantEffect {name: string; img?: string; level?: {min?: number | null; max?: number | null; class?: string}; ruleElements: Data[];
  grantedActions?: Data[]; dropsRules?: Array<{type: string; domain: string}>; lostOnHit?: boolean; trained?: boolean}

/** The effect whose level range holds `level` (the first with none when nothing matches). */
export function enchantEffectFor(effects: readonly EnchantEffect[], level: number): EnchantEffect | null {
  const inRange = (effect: EnchantEffect) => !effect.level || (((effect.level.min ?? 0) <= level) && (level <= (effect.level.max ?? Infinity)));
  return effects.find(inRange) ?? null;
}

/** Which of a creator's enchantments with one key end so a new one fits `limit`: the oldest first. */
export function enchantmentsPastLimit(existing: ReadonlyArray<{at: number}>, limit: number): number {
  return Math.max(existing.length + 1 - Math.max(Math.trunc(limit), 1), 0);
}

/**
 * Every Item effect in the world with `key` made by `creatorRef`: its Item and when it was made. An unlinked Token's
 * creature counts only the Items its base Actor doesn't have (the rest it inherits, and they are counted there).
 */
export function enchantmentsOf(game: Data, key: string, creatorRef: string) {
  const holders: Array<{actor: Data; skip?: Data}> = [...(game.actors ?? [])].map((actor: Data) => ({actor}));
  for ( const scene of game.scenes ?? [] ) for ( const token of scene.tokens ?? [] ) {
    // Its own Items alone count, so one not built yet that stores none is not asked.
    if ( !token.actorLink && worthBuilding(token, delta => holds(delta.items)) && token.actor ) holders.push({actor: token.actor, skip: game.actors?.get?.(token.actorId)?.items});
  }
  return holders.flatMap(({actor, skip}) => [...(actor.items ?? [])].filter((item: Data) => !skip?.has?.(item.id)).flatMap((item: Data) => [...(item.effects ?? [])]
    .filter((effect: Data) => (effect.flags?.wildpath?.enchantment?.key === key) && (effect.flags.wildpath.enchantment.creatorRef === creatorRef))
    .map((effect: Data) => ({effect, item, at: Number(effect.flags.wildpath.enchantment.at) || 0}))));
}

/**
 * The spells on objects within `feet` of a Token's space (an Item enchanted by a spell, its level known: Magic Weapon),
 * held by creatures whose Tokens are that near: what Dispel Magic can choose as its object (2024 RAW). Measured as targets
 * are, between the nearest spaces.
 */
export function enchantedObjectsWithin(token: Data, feet: number): Array<{token: Data; item: Data; effect: Data}> {
  const scene = token?.parent;
  if ( !scene ) return [];
  const adapter = createFoundryV14TacticalGridAdapter({scene});
  const from = adapter.tokenToSpace(token) as {ok: boolean; footprint?: Data};
  if ( !from.ok || !from.footprint ) return [];
  const grid = Number(scene.grid?.distance) || 5;
  return [...(scene.tokens ?? [])].flatMap((holder: Data) => {
    // Not one held on another plane (planeOf: an Ethereal creature's, or anyone's but its own for a Banished one).
    const to = (holder.actor && (planeOf(holder.actor) === planeOf(token.actor))) ? adapter.tokenToSpace(holder) as {ok: boolean; footprint?: Data} : null;
    if ( !to?.ok || !to.footprint || (feetApart(from.footprint as never, to.footprint as never, grid) > feet) ) return [];
    return [...(holder.actor.items ?? [])].flatMap((item: Data) => [...(item.effects ?? [])]
      .filter((effect: Data) => Number.isFinite(Number(effect.flags?.wildpath?.enchantment?.spellLevel ?? NaN)))
      .map((effect: Data) => ({token: holder, item, effect})));
  });
}

export function createFoundryEnchantments({game, logger=console}: {game: Data; logger?: {warn(...args: unknown[]): void}}) {
  /** After an Action that enchants, on the active GM: the chosen Item gets its effect. */
  async function afterResolution({options, state}: {options?: {actor?: Data; action?: Data}; state?: Data}) {
    const spec = state?.actionDefinition?.enchant as {choiceId: string; optionChoiceId?: string; key?: string; limit?: unknown;
      attunement?: boolean; effects: EnchantEffect[]} | undefined;
    const actor = options?.actor;
    if ( !spec || !actor || (game.users?.activeGM?.id !== game.user?.id) ) return null;
    const choices = state?.configuration?.choices;
    const chosen = Array.isArray(choices) ? choices.find((entry: Data) => entry?.id === spec.choiceId) : null;
    const item = actor.items?.get?.(String(chosen?.value ?? chosen?.optionId ?? ""));
    if ( !item ) {
      logger.warn("Wild Path | The Item an enchantment picked is not its creature's", spec);
      return null;
    }
    const levelOf = (effect: EnchantEffect) => (effect.level?.class
      ? Number(evaluateValueExpression({type: "class-level", class: effect.level.class}, {actor, actorSystem: actor.system}).value) || 0
      : Number(actor.system?.details?.level) || 0);
    // The one its user chose (`optionChoiceId`: its index), else the one for its creator's level.
    const option = (spec.optionChoiceId && Array.isArray(choices)) ? choices.find((entry: Data) => entry?.id === spec.optionChoiceId) : null;
    const effect = option ? (spec.effects[Number(option.value ?? option.optionId)] ?? null)
      : (spec.effects.find(entry => enchantEffectFor([entry], levelOf(entry)) === entry) ?? null);
    if ( !effect ) return null;
    const key = String(spec.key ?? state?.actionDefinition?.id ?? "enchantment");
    // One with its key per Item (a weapon's every form: they share their bindings): a new one replaces it, which is no
    // ending (its `effect.ended` does not run). A fresh options object each time: Foundry writes into it.
    for ( const form of weaponForms(item, actor.items) as Data[] ) {
      const same = [...(form.effects ?? [])].filter((entry: Data) => entry.flags?.wildpath?.enchantment?.key === key).map((entry: Data) => entry.id);
      if ( same.length ) await form.deleteEmbeddedDocuments("ActiveEffect", same, {wildpath: {ended: false}});
    }
    if ( spec.limit != null ) {
      const limit = Number(evaluateValueExpression(spec.limit, {actor, actorSystem: actor.system}).value) || 1;
      const existing = enchantmentsOf(game, key, actor.uuid).sort((a, b) => a.at - b.at);
      for ( const {effect: old} of existing.slice(0, enchantmentsPastLimit(existing, limit)) ) {
        try { await old.delete(); } catch (error) { logger.warn("Wild Path | An ended enchantment was already gone", error); }
      }
    }
    // A spell's keeps its level, so Dispel Magic can end it (the slot it was cast with, else the spell's own).
    const tags = (state?.actionDefinition?.tags ?? []) as string[];
    const spellLevel = tags.includes("spell") ? Number(state?.configuration?.castingLevel ?? state?.actionDefinition?.metadata?.spellLevel) : NaN;
    // Brought by gear that needs attunement (Armor of Resistance, put on a base armor): the binding counts only while that
    // gear is attuned on the binding's creature, so the creature attunes once, to the gear (Q43 (b)).
    const gear = actor.items?.get?.(String(options?.action?.flags?.wildpath?.grantedBy ?? ""));
    const [created] = await item.createEmbeddedDocuments("ActiveEffect", [{name: effect.name, ...(effect.img ? {img: effect.img} : {}),
      type: "effect", transfer: true, origin: state?.action?.uuid ?? null, system: {ruleElements: effect.ruleElements},
      flags: {wildpath: {enchantment: {key, creatorRef: actor.uuid, at: Date.now(), ...(Number.isFinite(spellLevel) ? {spellLevel} : {}),
        // What it comes from, for a `Suppress` (sourceTags): its Action's tags and the gear granting that Action.
        tags: [...new Set([...tags, ...sourceTags(options?.action, actor)])],
        // A magic item needing attunement whose base Item has none (a Luck Blade on a Longsword): the binding is attuned on
        // its own, and each new one starts unattuned (Q43, Q107 (a)).
        ...(spec.attunement ? {attunement: "required"} : {}), ...(gear?.system?.attunement ? {attunedWith: gear.id} : {}),
        ...(effect.grantedActions?.length ? {grantedActions: effect.grantedActions} : {}),
        ...(effect.dropsRules?.length ? {dropsRules: effect.dropsRules} : {}), ...(effect.lostOnHit ? {lostOnHit: true} : {}),
        ...(effect.trained ? {trained: true} : {})}}}}]);
    return created ?? null;
  }
  return {afterResolution};
}
