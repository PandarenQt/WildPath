import {resolveActorResourcePayment} from "../resolvers/resource-resolver.mjs";
import {evaluateValueExpression} from "../helpers/value-expressions.mjs";
import {isCreatureType} from "../helpers/creature-facts.mjs";
import {combineRollModes} from "../helpers/rolls.mjs";
import {resolveActorSaveStatistic} from "../helpers/combat-statistics.mjs";
import {effectGiverActor, itemCounts, ruleAttuned, sourceSuppressed} from "../helpers/effect-sources.mjs";
import {foundryActorSystemSnapshot} from "./foundry-v14-actor-system-adapter.mjs";

type Data = Record<string, any>;

/**
 * Who pays a rule's use: its own creature, or with `poolOf: "source"` on an effect's rule the creature that gave the
 * effect (Gift of the Protectors: the warlock's once-a-Long-Rest use, whichever named creature drops). Null when that
 * giver is gone or cannot be read.
 */
function payerOf(spec: Data, effect: Data | null, actor: Data, actorSystem: Data | null | undefined): {payer: Data; system: Data | null | undefined} | null {
  if ( spec.poolOf !== "source" ) return {payer: actor, system: actorSystem};
  const giver = effect ? (effectGiverActor as (effect: unknown) => Data | null)(effect) : null;
  if ( !giver ) return null;
  if ( giver === actor ) return {payer: actor, system: actorSystem};
  try { return {payer: giver, system: foundryActorSystemSnapshot(giver as never) as Data}; } catch { return null; }
}

/**
 * What keeps a creature up when damage would drop it to 0 Hit Points: its feature's `health.zero` Trigger (Relentless
 * Endurance, Relentless Rage, Undead Fortitude), worked out for it now (hit points, the DC from its uses, its save bonus
 * and roll mode, and the use it pays). Null when it has none that applies. A use another creature pays (`poolOf:
 * "source"`) names it as `payerRef`, and `register` is given that Actor, so an Action's commit can pay on it. A rule
 * whose `notOn` lists `killed` is passed over when `definition`, the damaging Action, kills this creature outright at 0
 * (killsAtZeroFor: Relentless Endurance's "but not killed outright" against Disintegrate). With `instantDeath`, only a rule
 * that also stops an effect killing its creature with no damage, and massive damage (`zeroHp.instantDeath`: Death Ward).
 * shortcut: such a rule paying a pool or asking for a save is passed over there; upgrade when one exists.
 * `spentWards` are the effects that kept it up already and end once their Action is over: none answers again.
 */
export function zeroHpFor(actor: Data | null | undefined, actorSystem: Data | null | undefined,
  {register, definition, instantDeath=false, spentWards=[]}: {register?: (payer: Data) => void; definition?: Data | null; instantDeath?: boolean;
    spentWards?: readonly unknown[]} = {}): Data | null {
  if ( !actor ) return null;
  // Its features' rules, and its effects' (2024 Death Ward: "the target instead drops to 1 Hit Point, and the spell
  // ends"): a Trigger from an effect names it (`effectUuid`), which ends once it is used unless its spec
  // says `endsEffect: false` (a name on Gift of the Protectors' page stays); a Phase's effect stays.
  // Neither while a Suppress rule of its creature silences it (an Antimagic Field over Death Ward).
  const owners = [...[...(actor.items ?? [])].filter((item: Data) => itemCounts(item, actor)).map((item: Data) => ({item, effect: null})),
    ...[...(actor.effects ?? [])].filter((effect: Data) => !effect?.disabled && !spentWards.includes(effect.uuid) && !sourceSuppressed(effect, actor))
      .map((effect: Data) => ({item: effect, effect}))];
  for ( const {item, effect} of owners ) {
    for ( const rule of item?.system?.ruleElements ?? [] ) {
      const spec = ((rule?.type === "Trigger") && (rule.data?.event === "health.zero")) ? rule.data.zeroHp
        : ((rule?.type === "Phase") && (rule.data?.on === "zero-hp")) ? phaseSpec(actor, rule.data) : null;
      if ( !spec || !ruleAttuned(rule, item) || (spec.whileStatus && !actor.statuses?.has?.(spec.whileStatus)) ) continue;
      if ( spec.notOn?.includes?.("killed") && killsAtZeroFor(definition, actor) ) continue;
      if ( instantDeath && ((spec.instantDeath !== true) || spec.pool || (spec.mode === "save")) ) continue;
      const paying = payerOf(spec, effect, actor, actorSystem);
      if ( !paying ) continue;
      const poolId = spec.pool ?? spec.dc?.usesPool ?? null;
      const payment = poolId ? resolveActorResourcePayment({actorSystem: paying.system, cost: {allOf: [{capability: poolId, amount: 1}]}}) : null;
      if ( payment && !payment.ok ) continue;
      const pool = (paying.system?.pools ?? []).find((entry: Data) => entry.id === poolId);
      if ( payment && (paying.payer !== actor) ) register?.(paying.payer);
      const value = (expression: unknown) => ((expression && (typeof expression === "object")) ? Number(evaluateValueExpression(expression, {actor, actorSystem}).value)
        : Number(expression));
      const ability = spec.ability ?? null;
      const save = ability ? resolveActorSaveStatistic(actor, ability) : null;
      const rollMode = ability ?combineRollModes(actor.getRollModes?.(["save", `save.${ability}`], {}) ?? []) : null;
      return {name: item.name ?? "", mode: (spec.mode === "save") ? "save" : "set", hitPoints: Math.max(Math.trunc(value(spec.hitPoints ?? 1) || 1), 1),
        ...((effect?.uuid && (rule.type === "Trigger") && (spec.endsEffect !== false)) ? {effectUuid: effect.uuid} : {}),
        ...(spec.flag ? {flag: spec.flag, actorUuid: actor.uuid ?? null} : {}),
        ...(ability ? {ability, saveBonus: save?.totalModifier ?? 0,
          // Its d20's floor (Trance of Order), as on any save.
          ...(save?.naturalMinimum ? {naturalMinimum: save.naturalMinimum} : {}),
          ...((rollMode && (rollMode !== "normal")) ? {rollMode} : {})} : {}),
        ...((spec.dc?.base != null) ? {dc: Number(spec.dc.base)
          + ((Number(spec.dc.perUse) || 0) * Math.max((Number(pool?.max) || 0) - (Number(pool?.value) || 0), 0))} : {}),
        ...((spec.dc?.plusDamage != null) ? {dcPlusDamage: Number(spec.dc.plusDamage)} : {}),
        ...(spec.notOn?.length ? {notOn: [...spec.notOn]} : {}),
        ...(payment ? {payment: {plan: payment.mutationPlan, payerRef: paying.payer.uuid}} : {})};
    }
  }
  return null;
}

/**
 * What `actor`, a target of `definition` (a declared Action or a reaction), brings against it: what keeps it up when its
 * damage drops it to 0 Hit Points, and what negates an effect of it that kills with no damage and answers its massive damage.
 */
export function zeroHpAgainst(actor: Data | null | undefined, actorSystem: Data | null | undefined, definition: Data | null | undefined,
  register?: (payer: Data) => void): {zeroHp: Data | null; deathWard: Data | null} {
  return {zeroHp: definition?.damage?.length ? zeroHpFor(actor, actorSystem, {definition, ...(register ? {register} : {})}) : null,
    deathWard: (definition?.effects?.length || definition?.damage?.length) ? zeroHpFor(actor, actorSystem, {instantDeath: true}) : null};
}

/**
 * Whether an Action's damage kills `actor` outright at 0 Hit Points (`killsAtZero`: true, Disintegrate; `{types}`, only
 * creatures of those types: a Shadow Dragon's breath and a Humanoid).
 */
export function killsAtZeroFor(definition: Data | null | undefined, actor: Data | null | undefined): boolean {
  const kills = definition?.killsAtZero as true | {types?: unknown} | undefined;
  if ( kills === true ) return true;
  return (Array.isArray(kills?.types) && kills.types.some(type => isCreatureType(actor, type)));
}

/**
 * A `Phase` (a mythic creature's) as a zero-HP rule: it sets `restore` Hit Points and `mythicPhase`, the flag the `mythic`
 * Forbid reads (actor.mjs); `once`, only while that is unset.
 */
function phaseSpec(actor: Data, data: Data): Data | null {
  const flag = "mythicPhase";
  if ( (data.once !== false) && actor.flags?.wildpath?.[flag] ) return null;
  return {mode: "set", hitPoints: data.restore, flag};
}

/**
 * A Phase that kept its creature up begins: its flag is set (`mythicPhase`, which the `mythic` Forbid reads), and everyone is
 * told, as the card that dropped it is. The line names mythic actions, the only thing a phase unlocks yet.
 */
export async function beginPhase(actor: Data | null | undefined, rule: Data | null | undefined, {game = (globalThis as Data).game}: {game?: Data} = {}) {
  if ( !rule?.flag || (typeof actor?.setFlag !== "function") ) return;
  await actor.setFlag("wildpath", rule.flag, true);
  const text = game?.i18n?.format?.("WILDPATH.NOTIFY.PhaseBegan", {name: actor.name ?? "", feature: rule.name ?? ""}) ?? actor.name ?? "";
  const escape = (globalThis as Data).foundry?.utils?.escapeHTML ?? ((value: string) => value);
  await (globalThis as Data).ChatMessage?.create?.({speaker: {alias: actor.name ?? ""}, content: `<p>${escape(String(text))}</p>`});
}
