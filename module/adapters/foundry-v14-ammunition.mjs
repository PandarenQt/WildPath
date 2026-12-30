/**
 * Ammunition (2024, 2026-10-21). A weapon with the Ammunition property names the kind it fires (`definition.ammunition`:
 * "arrow", "crossbowBolt", "slingBullet", "blowgunNeedle", "firearmBullet"); its character's gear of that kind (an
 * Item whose `flags.wildpath.source.subtype` is it) supplies it.
 * - An attack without any is refused (foundry-multiplayer-runtime.mjs); each attack spends one, on the authority, or as
 *   many as its creature's `ammunition` Modifiers say (ammunitionUsed); at -2 or lower its weapon makes its own and none
 *   is needed or fired (an Energy Bow).
 * - In combat, what it spends is counted on its creature (`flags.wildpath.ammunitionSpent`, by Item). When the combat
 *   ends, the GM is asked whether its creatures recover half of it (2024: "After a fight, you can spend 1 minute to
 *   recover half the ammunition, rounded down"). Only characters: a stat block's attacks need none.
 * - The piece a shot fires (firedAmmunition) is its equipped gear of that kind first: a magic piece is gear with a
 *   binding (Ammunition +1, Ammunition of Slaying), whose rules count only while it is equipped, so equipping it is how
 *   its character readies it. The shot carries it as a weapon of its own (`weapon:<id>`, its working bindings'
 *   `enchanted:<key>`: combat-statistics.mjs), so the piece's rules and hit riders reach the shot that spends it.
 * - A binding lost on a hit (`flags.wildpath.enchantment.lostOnHit`: "once it hits, it is no longer magical") is one
 *   magic piece in its stack: a shot from that stack that hits ends it (its effect deleted, its rules and rider with it),
 *   and the piece is counted for recovery as any other, now mundane. shortcut: a shot that misses leaves the binding, so
 *   the stack's next shot is the magic piece again rather than waiting for its recovery; upgrade when recovery can move
 *   pieces between stacks.
 */
import {isCombatantOf, startedCombats} from "../helpers/combat.mjs";
import {attackTags} from "../helpers/combat-statistics.mjs";
import {unidentifiedName} from "../helpers/effect-sources.mjs";

/** The kinds of ammunition a weapon fires; the Builder offers them as suggestions. */
export const AMMUNITION_KINDS = Object.freeze(["arrow", "crossbowBolt", "slingBullet", "blowgunNeedle", "firearmBullet"]);

/**
 * Whether `item` is a stack of magic ammunition (a binding on it, or rules of its own) that is not equipped, so that its
 * magic doesn't count: its row on the sheet says so. Not of one its player has yet to identify, which would tell it is magic.
 */
export function idleMagicAmmunition(item, {isGM=false}={}) {
  return (item?.type === "gear") && (item.system?.active !== true) && AMMUNITION_KINDS.includes(item.flags?.wildpath?.source?.subtype)
    && (isGM || (unidentifiedName(item) === null))
    && ((item.system?.ruleElements ?? []).length > 0 || [...(item.effects ?? [])].some(effect => effect.flags?.wildpath?.enchantment && !effect.disabled));
}

/** Its creature's gear of `kind` with some left, its equipped pieces first, else in its order. */
export function ammunitionOf(actor, kind) {
  const pieces = [...(actor?.items ?? [])].filter(item => (item.type === "gear") && (item.flags?.wildpath?.source?.subtype === kind)
    && ((Number(item.system?.quantity) || 0) > 0));
  return [...pieces.filter(item => item.system?.active === true), ...pieces.filter(item => item.system?.active !== true)];
}

/** What its creature's `ammunition` Modifiers add to an attack with these tags. */
const ammunitionAdded = (actor, item, tags) => Math.trunc(Number(actor?.getStatistic?.(["ammunition"], {item, auras: true, tags})?.totalModifier) || 0);

/**
 * The piece of ammunition an attack Action of `actor` fires and spends: a character's first (ammunitionOf), else null. Null
 * too for a weapon that makes its own (its Modifiers, on the attack's `tags`, at -2 or lower).
 */
export function firedAmmunition(actor, definition, {item=null, tags=[]}={}) {
  if ( !definition?.ammunition || !definition.attack || (actor?.type !== "character") ) return null;
  const [piece] = ammunitionOf(actor, definition.ammunition);
  return (piece && (ammunitionAdded(actor, item, tags) > -2)) ? piece : null;
}

/**
 * How many pieces an attack Action uses up: one, and what its creature's `ammunition` Modifiers add, never below 0 (-1: its
 * ammunition is not used up; +2: three at once), an aura's too. They see the attack's tags.
 */
export function ammunitionUsed(actor, definition, item=null) {
  return Math.max(1 + ammunitionAdded(actor, item, attackTags(actor, definition, {item}).tags), 0);
}

/** Whether an Action of `actor` needs ammunition it does not have: what it uses up, and one even when it uses none (-1), but at -2 or lower. */
export function lacksAmmunition(actor, definition, item=null) {
  if ( !definition?.ammunition || (actor?.type !== "character") ) return false;
  const held = ammunitionOf(actor, definition.ammunition).reduce((sum, piece) => sum + Number(piece.system.quantity), 0);
  const added = ammunitionAdded(actor, item, attackTags(actor, definition, {item}).tags);
  return held < Math.max(1 + added, Math.min(2 + added, 1));
}

/** After an attack Action: its ammunition spent (ammunitionUsed), the piece it fired first, and counted when in combat. */
export async function spendAmmunition({options, state}, {game}) {
  const actor = options?.actor;
  const fired = attackTags(actor, state?.actionDefinition, {item: options?.action ?? null}).ammunitionId;
  const item = fired ? [...actor.items].find(entry => entry.id === fired) ?? null : null;
  if ( !item ) return null;
  // A hit ends each working binding lost on a hit: the magic piece was the one fired.
  const lost = state?.results?.attackResolution?.hits?.length ? [...(item.effects ?? [])]
    .filter(effect => effect.flags?.wildpath?.enchantment?.lostOnHit && !effect.disabled && !effect.isSuppressed).map(effect => effect.id) : [];
  if ( lost.length ) await item.deleteEmbeddedDocuments("ActiveEffect", lost);
  let left = ammunitionUsed(actor, state.actionDefinition, options.action ?? null);
  const spent = {...(actor.flags?.wildpath?.ammunitionSpent ?? {})};
  if ( !left ) return item;
  for ( const piece of ammunitionOf(actor, state.actionDefinition.ammunition) ) {
    const held = Number(piece.system.quantity);
    const taken = Math.min(held, left);
    await piece.update({"system.quantity": held - taken});
    spent[piece.id] = (Number(spent[piece.id]) || 0) + taken;
    left -= taken;
    if ( !left ) break;
  }
  if ( startedCombats(game).some(combat => [...(combat.combatants ?? [])].some(combatant => isCombatantOf(combatant, actor))) ) {
    await actor.setFlag("wildpath", "ammunitionSpent", spent);
  }
  return item;
}

/** What each creature of `actors` spent this combat, and the half it may recover: `[{actor, item, spent, recover}]`. */
export function recoverable(actors=[]) {
  return [...new Set(actors.filter(Boolean))].flatMap(actor => Object.entries(actor.flags?.wildpath?.ammunitionSpent ?? {})
    .map(([itemId, spent]) => ({actor, item: actor.items?.get?.(itemId) ?? null, spent: Number(spent) || 0,
      recover: Math.floor((Number(spent) || 0) / 2)}))
    .filter(entry => entry.item));
}

/** When a combat ends, on the active GM: ask whether its creatures recover half the ammunition they spent. */
export async function offerAmmunitionRecovery(combat, {game}) {
  if ( !game?.user?.isGM || (game.users?.activeGM && (game.users.activeGM.id !== game.user.id)) ) return [];
  const actors = [...(combat?.combatants ?? [])].map(combatant => combatant.actor);
  const entries = recoverable(actors);
  if ( !entries.length ) return [];
  const lines = entries.map(({actor, item, spent, recover}) => `<li>${globalThis.foundry.utils.escapeHTML(game.i18n.format("WILDPATH.AMMUNITION.Line",
    {name: actor.name, spent, item: item.name, recover}))}</li>`).join("");
  const DialogV2 = globalThis.foundry?.applications?.api?.DialogV2;
  const recover = await DialogV2?.confirm?.({classes: ["wildpath", "themed", "theme-light"], window: {title: game.i18n.localize("WILDPATH.AMMUNITION.Title")},
    content: `<p>${game.i18n.localize("WILDPATH.AMMUNITION.Hint")}</p><ul>${lines}</ul>`});
  for ( const {actor, item, recover: count} of entries ) {
    if ( recover && count ) await item.update({"system.quantity": (Number(item.system.quantity) || 0) + count});
  }
  for ( const actor of new Set(entries.map(entry => entry.actor)) ) await actor.unsetFlag("wildpath", "ammunitionSpent");
  return recover ? entries : [];
}
