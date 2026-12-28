/**
 * Spell Scrolls (2024 DMG, 2026-10-21). A scroll is gear carrying its spell's Action (`flags.wildpath.grantedActions`),
 * which comes with it onto whoever holds it (documents/item.mjs). Read, it casts its spell:
 * - at the spell's own level, with no slot, and with the scroll's save DC and attack bonus (by level, below);
 * - a creature that casts no spells can't read it; one whose highest spell level is below the spell's makes an ability
 *   check with its spellcasting ability, DC 10 + the spell's level, and on a failure the spell is gone (Item#use);
 * - either way, once read the scroll crumbles (adapters: consumeScroll);
 * - only a creature with the spell on one of its classes' spell lists reads it (`metadata.spellLists`, from dnd5e's
 *   lists); a spell on no list (homebrew) any spellcaster reads.
 */
import {destroyOne} from "../adapters/foundry-v14-item-outcomes.mjs";

import {withoutComponents} from "./action-configuration.mjs";
import {withGrantedCastingAbility} from "./action-definitions.mjs";
import {withSourceDC} from "./effect-sources.mjs";
import {atCastLevel, spellBaseLevel} from "./spellcasting.mjs";
import {evaluateValueExpression} from "./value-expressions.mjs";
import {resolveActorAttackStatistic} from "./combat-statistics.mjs";
import {summonerAttackBonus, summonerSaveDC} from "../adapters/foundry-v14-summons.mjs";

/** Whether `actor` has the spell on one of its classes' lists: its class Items' identifiers against the spell's lists. */
export function onSpellList(actor, definition) {
  const lists = definition?.metadata?.spellLists ?? [];
  if ( !lists.length ) return true;
  const items = [...(actor?.items ?? [])];
  // A third caster (Eldritch Knight, Arcane Trickster) casts from the Wizard's list through its subclass.
  const thirdCaster = items.some(item => (item.type === "subclass") && (item.system?.spellcasting?.progression === "third"));
  return items.some(item => (item.type === "class") && lists.includes(item.system?.identifier)) || (thirdCaster && lists.includes("wizard"));
}

/** The scroll's save DC and attack bonus by spell level (2024 DMG). */
export const SCROLL_STATS = Object.freeze([[13, 5], [13, 5], [13, 5], [15, 7], [15, 7], [17, 9], [17, 9], [18, 10], [18, 10], [19, 11]]
  .map(([dc, attack]) => ({dc, attack})));

/**
 * A spell Action's own level: its `metadata.spellLevel` when a finite number, else the lowest its slot choice names
 * (spellBaseLevel), else 0 (a cantrip). The action bar groups spells by it too.
 */
export function spellLevelOf(definition) {
  const own = definition?.metadata?.spellLevel;
  if ( (typeof own === "number") && Number.isFinite(own) ) return own;
  return spellBaseLevel(definition) ?? 0;
}

/**
 * What a spell cast from an Item loses: its components, every one (the owner, 2026-12-06), so nothing that bars them stops it
 * and Counterspell, which answers a component it perceives, doesn't answer it. A converted magic item's already lack them.
 */
export function castFromItem({tags, metadata}) {
  const {materials: _materials, ...kept} = metadata ?? {};
  return {tags: withoutComponents(tags, ["verbal", "somatic", "material", "costly-material"]), metadata: kept};
}

/**
 * The spell its scroll casts: no slot, at its own level, with the scroll's DC (of a save its effects carry too, and with no
 * `dc.spell` bonus of its reader's: `spellDcBonus`) and attack bonus; reading it uses it up.
 */
export function scrollDefinition(definition) {
  const level = spellLevelOf(definition);
  const {dc, attack} = SCROLL_STATS[Math.min(Math.max(level, 0), 9)];
  const {tags, metadata} = castFromItem(definition);
  const configuration = (definition.configuration ?? []).filter(choice => choice.id !== "spell-slot");
  return {...definition, id: `${definition.id}:scroll`, label: definition.label, tags: [...new Set([...tags, "scroll"])],
    configuration, scroll: true, spellDcBonus: 0, metadata: {...metadata, spellLevel: level},
    ...(definition.effects ? {effects: withSourceDC(definition.effects, () => dc)} : {}),
    ...(definition.save ? {save: {...definition.save, dc: {value: dc}}} : {}),
    ...(definition.attack ? {attack: {...definition.attack, fixedBonus: attack}} : {})};
}

/** The highest spell level a creature casts (its slots or Pact Magic), 0 for one that casts only cantrips or none. */
export function highestSpellLevel(actor) {
  const spellcasting = actor?.system?.spellcasting ?? {};
  const slots = (spellcasting.slots ?? []).map((count, index) => ((Number(count) > 0) ? index + 1 : 0));
  const pact = (Number(spellcasting.pact?.slots) > 0) ? (Number(spellcasting.pact?.level) || 0) : 0;
  return Math.max(0, ...slots, pact);
}

/** A read Spell Scroll crumbles: one fewer of its gear, and gone (with its Actions) at none (destroyOne, as an item row's). */
export async function consumeScrollOf(action) {
  const scroll = action?.actor?.items?.get?.(action.flags?.wildpath?.grantedBy);
  if ( scroll ) await destroyOne(scroll);
}

/** The levels of spells gear holds (its `grantedActions` entries marked `held`: Ring of Spell Storing's), for its capacity. */
export function heldLevels(gear) {
  return (gear?.flags?.wildpath?.grantedActions ?? [])
    .reduce((sum, entry) => sum + (Number(entry?.system?.definition?.held?.level) || 0), 0);
}

// The value terms that are a caster's own, worked out on the creature that stored the spell.
const CASTER_TERMS = new Set(["spellcasting-modifier", "spellcastingModifier", "proficiency-bonus", "proficiencyBonus"]);

/**
 * A spell Action Item's definition cast with `caster`'s numbers, worked out now, whoever casts it later ("the spell save
 * DC, spell attack bonus, and spellcasting ability of the original caster"): every spellcasting modifier or proficiency
 * bonus term in it; its save DC (`save.dc: {value}`) and its bonus to it (`spellDcBonus`, its `dc.spell`: a Robe of the
 * Archmagi), in place of its later caster's; its spell attack bonus (`attack.fixedBonus`), less what changes any attack
 * roll, which its later caster's roll takes from that creature; and a summon's matched numbers (`summon.match`: attack
 * bonus, save DC and spellcasting modifier).
 * shortcut: other caster terms (a class level) are read on whoever casts it; upgrade when a storable spell reads one.
 */
export function withCasterNumbers(spell, caster) {
  const raw = withGrantedCastingAbility(spell.system.definition, spell);
  const context = {actor: caster, actorSystem: caster.system};
  const tags = raw.tags ?? [];
  const pin = value => {
    if ( Array.isArray(value) ) return value.map(pin);
    if ( !value || (typeof value !== "object") ) return value;
    if ( CASTER_TERMS.has(value.type) ) return {type: "constant", value: Number(evaluateValueExpression(value, context).value) || 0};
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, pin(entry)]));
  };
  const dc = raw.save?.dc?.valueExpression ? evaluateValueExpression(raw.save.dc.valueExpression, context) : null;
  const dcBonus = Number(caster.getStatistic?.("dc.spell", {item: spell, tags})?.totalModifier) || 0;
  const attackBonus = attack => Number(resolveActorAttackStatistic(caster, attack, {item: spell, tags})?.totalModifier) || 0;
  const attack = raw.attack ? attackBonus(raw.attack) - attackBonus({...raw.attack, statistic: null, fixedBonus: 0}) : null;
  const summon = (raw.summon && (raw.summon.copyTarget == null)) ? {...raw.summon, match: {...(raw.summon.match ?? {}),
    ...(raw.summon.match?.attacks ? {attacks: summonerAttackBonus(caster)} : {}),
    ...(raw.summon.match?.saves ? {saves: summonerSaveDC(caster, {item: spell, tags})} : {}),
    modifier: Number(evaluateValueExpression({type: "spellcasting-modifier"}, context).value) || 0}} : null;
  return {...pin(raw), spellDcBonus: dcBonus, ...(summon ? {summon: pin(summon)} : {}),
    ...(dc?.ok ? {save: {...raw.save, dc: {value: dc.value}}} : {}),
    ...(raw.attack ? {attack: {...raw.attack, fixedBonus: attack}} : {})};
}

/**
 * A spell held by gear (`storeSpell`: Ring of Spell Storing, Ioun Stone of Reserve), as the Action Item data its gear
 * carries in `flags.wildpath.grantedActions`, so it travels with the gear (WildPathItem#addGrantedActions): `spell` (an
 * Action Item of `caster`, who stored it) cast free at `level` (atCastLevel) with its storer's numbers (withCasterNumbers).
 * Its own casting time is still paid by whoever casts it, and its rules come with it (a reaction spell's Trigger, Shield's).
 * Its source stays the spell's, so its cast level is recorded for its follow-ups. `held: {level}` counts it against its
 * gear's capacity and makes it leave once cast.
 */
export function heldSpellEntry(spell, caster, level, {gear, randomID=globalThis.foundry?.utils?.randomID}={}) {
  const numbered = withCasterNumbers(spell, caster);
  const name = `${spell.name} (${gear?.name ?? ""})`;
  const definition = {...atCastLevel(numbered, level), ...castFromItem(numbered), id: `${numbered.id}:held:${randomID()}`, label: name, held: {level}};
  const source = spell.flags?.wildpath?.source;
  return {name, type: "action", img: spell.img, system: {active: true, description: spell.system.description ?? "", definition,
    ruleElements: structuredClone(spell.system.ruleElements ?? [])}, ...(source ? {flags: {wildpath: {source}}} : {})};
}

/** A spell Action Item's scroll: gear named for it, carrying the Action that casts it from the scroll. */
export function scrollItemData(spell, {name=null}={}) {
  const definition = scrollDefinition(spell.system.definition);
  const label = name ?? `Spell Scroll (${spell.name})`;
  return {name: label, type: "gear", img: "icons/sundries/scrolls/scroll-bound-sealed-red.webp",
    system: {quantity: 1, weight: 0, description: spell.system.description ?? ""},
    flags: {wildpath: {scrollLevel: spellLevelOf(spell.system.definition), grantedActions: [{name: `${spell.name} (Scroll)`, type: "action", img: spell.img,
      system: {active: true, description: spell.system.description ?? "", definition: {...definition, label: `${spell.name} (Scroll)`},
        ruleElements: []}}]}}};
}
