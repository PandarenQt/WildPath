import {WILDPATH} from "../config.mjs";
import {collectionContents} from "./collections.mjs";
import {RULE_ELEMENT_TYPES, collectRuleElementContributions, evaluateRuleElement, normalizeRuleElementType} from "./rule-elements.mjs";
import {evaluatePredicate} from "./predicates.mjs";
import {effectGiverActor, sourceRefDocument, tokensOf} from "./related-creatures.mjs";
import {evaluateValueExpression} from "./value-expressions.mjs";
// A cycle (action-definitions reaches this module through combat-statistics); read only inside functions.
import {validateActionDefinition} from "./action-definitions.mjs";
import {noticeText} from "./gm-notice.mjs";

// Moved to related-creatures.mjs (predicates read them there); kept exported here for their readers.
export {effectGiverActor, sourceRefDocument};

/**
 * Where a creature's effects came from. A condition or custom effect names its source by Actor or Token ref, or by
 * the uuid of the Item (an Action) that applied it, in `flags.wildpath.conditionEffect.sourceRef` (else its
 * `originRef` or `origin`). Grappled and Charmed depend on it, and so does a `Reveal` effect.
 */

/**
 * Every ref a creature's effects may name it by: its Actor and each of its Tokens on any Scene (an unlinked Token's
 * creature has that one). No Token is asked for its `actor`, which would build an unlinked one's.
 */
export function creatureRefs(actor, game=globalThis.game) {
  return new Set([actor.uuid, `actor:${actor.id}`, ...tokensOf(actor, game).flatMap(token => [token.uuid, `token:${token.id}`,
    `token:${token.parent?.id}.${token.id}`])]);
}

/** Whether `value` names one of `refs` (a creature's creatureRefs), or an Item of it. */
function namedIn(refs, value) {
  const ref = String(value ?? "").replace(/^uuid:/, "");
  return !!ref && (refs.has(ref) || [...refs].some(owner => ref.startsWith(`${owner}.`)));
}

/**
 * The enabled effects on `holder` that came from `source`: its Actor, one of its Tokens, or one of its Items (as
 * effectGiverActor, by the `originRef`'s owner once what the `sourceRef` names is gone: a caster's Token placed anew).
 * `disabled: true` keeps the disabled ones too (what ending them reaches).
 */
export function effectsFrom(holder, source, game=globalThis.game, {disabled=false}={}) {
  if ( !holder?.effects || !source?.uuid ) return [];
  const refs = creatureRefs(source, game);
  const names = value => namedIn(refs, value);
  return collectionContents(holder.effects).filter(effect => {
    const {sourceRef, originRef} = effect?.flags?.wildpath?.conditionEffect ?? {};
    return (disabled || !effect.disabled) && (names(sourceRef ?? originRef ?? effect?.origin)
      || (!!sourceRef && names(originRef) && !sourceRefDocument(sourceRef, {game})));
  });
}

/** The flags of the effects that stand on a caster for its own concentration: an unautomated spell's, a lasting area's, its summons'. */
export const CONCENTRATION_MARKERS = Object.freeze(["concentrationMarker", "areaRegion", "summonTokens"]);

/**
 * Whether `actor` (known by `refs`, its creatureRefs) sustains `effect`, on `holder`, by concentration: the effect's
 * concentration source is the creature, one of its Tokens or one of its Items. Once the Token it was cast from is gone (the
 * party's new Tokens on the next Scene), a marker is its bearer's, and any other effect its casting Item's owner's. While
 * that Token stands, a copy of its creature carrying the same marker sustains nothing.
 */
export function sustainsEffect(actor, effect, holder, refs, game=globalThis.game) {
  const flags = effect?.flags?.wildpath ?? {};
  const {sourceRef, originRef} = flags.conditionEffect?.concentration ?? {};
  const names = value => namedIn(refs, value);
  if ( !sourceRef || names(sourceRef) ) return !!sourceRef;
  const own = (holder?.uuid === actor.uuid) && CONCENTRATION_MARKERS.some(flag => flags[flag]);
  return (own || names(originRef)) && !sourceRefDocument(sourceRef, {game});
}

/**
 * How many concentrations `actor` keeps at once: 1, and more with its `concentration.max` Modifiers. Every creature without
 * one keeps exactly one, and nothing of its casts is told apart.
 */
export function concentrationLimit(actor) {
  if ( !actor?.hasModifiers?.(["concentration.max"]) ) return 1;
  const more = (actor.getStatistic("concentration.max", {auras: true}).applied ?? [])
    .filter(modifier => [...(modifier.domains ?? [])].includes("concentration.max")).reduce((total, {value}) => total + (Number(value) || 0), 0);
  return Math.max(1 + Math.trunc(more), 1);
}

/** The cast a concentration's effect is of (`concentration.cast`: `<time>:<spell>`), "" for one that says none. */
export const concentrationCast = effect => String(effect?.flags?.wildpath?.conditionEffect?.concentration?.cast ?? "");

/** `sustained` (`{holder, effect}`: sustainedEffects) by the cast each is of, oldest first: `[{cast, entries}]`. Those that say none are one. */
export function concentrationGroups(sustained) {
  const groups = new Map();
  for ( const entry of sustained ) {
    const cast = concentrationCast(entry.effect);
    groups.set(cast, [...(groups.get(cast) ?? []), entry]);
  }
  return [...groups].map(([cast, entries]) => ({cast, entries})).sort((a, b) => (Number.parseInt(a.cast, 10) || 0) - (Number.parseInt(b.cast, 10) || 0));
}

/** The concentrations (`held`, concentrationGroups) a new one ends, so that no more than `limit` are kept: `chosen`'s first, then the oldest. */
export function endedByNew(held, limit, chosen=null) {
  return [...held.filter(({cast}) => cast === chosen), ...held.filter(({cast}) => cast !== chosen)].slice(0, Math.max(held.length - limit + 1, 0));
}

/**
 * The cast the effects of an Action are stamped with, or null for none: a new one of a creature that keeps several, or
 * for a follow-up (`starts` false) the newest of its `spell` still held, else the newest.
 */
export function castFor({held, limit, starts, spell, now=Date.now()}) {
  if ( starts ) return (limit > 1) ? `${Math.max(now, (Number.parseInt(held.at(-1)?.cast, 10) || 0) + 1)}:${spell}` : null;
  const of = ({cast}) => cast.slice(cast.indexOf(":") + 1) === spell;
  return (held.findLast(of) ?? held.at(-1))?.cast || null;
}

/**
 * `value` with each save DC worked out from the creature that gave it (`dc: {valueExpression, fromSource: true}`) as the
 * number `dcOf` makes of it; one it can't work out stays as written, for effectActionDefinition to read.
 */
export function withSourceDC(value, dcOf) {
  if ( Array.isArray(value) ) return value.map(entry => withSourceDC(entry, dcOf));
  if ( !value || (typeof value !== "object") ) return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => {
    const dc = ((key === "dc") && entry?.fromSource && entry.valueExpression) ? dcOf(entry) : null;
    return [key, Number.isFinite(dc) ? {value: dc} : withSourceDC(entry, dcOf)];
  }));
}

/**
 * An Action an effect carries (a Trigger's `data.action`, an entry of its `grantedActions`) as its creature uses it: a
 * save at its giver's DC (`save.dc: {valueExpression, fromSource: true}`: Sanctuary's caster's spell save DC, Dragon's
 * Breath's) worked out now from the creature its `sourceRef` names (an Item binding's `creatorRef`), and `"{{level}}"` its effect's level (Mirror Image's
 * duplicates left). Null when a `fromSource` DC has no giver to read. An effect an Action gave has its DC as a number
 * already, frozen as it landed (withSourceDC in resolverRequestFromEffectsDefinition); this reads what no Action froze.
 */
export function effectActionDefinition(effect, action, {fromUuidSync=globalThis.fromUuidSync}={}) {
  const dc = action?.save?.dc ?? null;
  let fixed = null;
  if ( dc?.fromSource ) {
    const sourceRef = effect?.flags?.wildpath?.conditionEffect?.sourceRef ?? effect?.flags?.wildpath?.enchantment?.creatorRef;
    const giver = sourceRef ? sourceRefDocument(sourceRef, {fromUuidSync}) : null;
    const source = giver?.actor ?? giver;
    fixed = (dc.valueExpression && source)
      ? Number(evaluateValueExpression(dc.valueExpression, {actor: source, actorSystem: source.system}).value) : null;
    if ( !Number.isFinite(fixed) ) return null;
  }
  const fixedDC = Number.isFinite(fixed) ? {...action, save: {...action.save, dc: {value: fixed}}} : action;
  return JSON.parse(JSON.stringify(fixedDC).replaceAll("\"{{level}}\"", String(Number(effect?.system?.level) || 1)));
}

/**
 * The Action Items a custom effect gives its creature while it lasts (its definition's `grantedActions`: Item data, as
 * a Spell Scroll carries, Dragon's Breath's Exhale), for its Actor to create: each with an id of its own made now
 * (`{item}` anywhere in the entry is that id: its own pool, as a cost and a GrantResource name it), its definition as
 * effectActionDefinition reads it, usable only while its creature has the effect's status (`requires` gains
 * `hasCondition`, so a disabled or suppressed effect greys it), and flagged `grantedByEffect: <effect id>` to go with it.
 * An entry whose bound definition is not a valid Action (its validator's `reason`), or whose giver's DC can't be read
 * (a lang key, `reasonKey`), is left out and listed in `refused` (`{name, reason?, reasonKey?}`).
 * An Item binding's (`flags.wildpath.enchantment.grantedActions`, an infusion's or a template's) go to whoever holds its
 * Item, usable only through a working binding of its key on that Item (`requires` gains `{equals: {path:
 * "enchantedItems.<item id>.<key>", value: true}}`: its Item equipped, and attuned when it needs it) and flagged
 * `grantedBy: <its Item's id>` too, so they leave with the Item as its own Actions do; `{{host}}` in them is that Item, as in
 * the binding's own rules (hostedRules: a Flame Tongue's flames). A `fromSource` DC is its binding's
 * creator's (`enchantment.creatorRef`: an infusion's artificer).
 * shortcut: the DC and `"{{level}}"` are read once, as the effect lands; a stacking effect's later level does not
 * rebuild its Actions. Upgrade when an effect's Action must scale with its count (refresh on system.level changing).
 */
export function effectGrantedItems(effect, {fromUuidSync=globalThis.fromUuidSync, randomID=globalThis.foundry?.utils?.randomID}={}) {
  const flag = effect?.flags?.wildpath?.conditionEffect ?? {};
  const binding = (effect?.parent?.documentName === "Item") ? (effect.flags?.wildpath?.enchantment ?? null) : null;
  const items = [];
  const refused = [];
  for ( const entry of flag.definition?.grantedActions ?? binding?.grantedActions ?? [] ) {
    const id = randomID();
    const own = JSON.parse(JSON.stringify(entry).replaceAll("{item}", id).replaceAll("{{host}}", binding ? effect.parent.id : "{{host}}"));
    const definition = effectActionDefinition(effect, own.system?.definition ?? {}, {fromUuidSync});
    if ( !definition ) {
      refused.push({name: own.name, reasonKey: "WILDPATH.NOTICE.GrantedActionNoGiver"});
      continue;
    }
    const gate = flag.conditionId ? {hasCondition: flag.conditionId}
      : (binding?.key ? {equals: {path: `enchantedItems.${effect.parent.id}.${binding.key}`, value: true}} : null);
    const requires = (definition.requires && gate) ? {all: [definition.requires, gate]} : (definition.requires ?? gate);
    const bound = requires ? {...definition, requires} : definition;
    const validation = validateActionDefinition(bound);
    if ( !validation.ok ) {
      refused.push({name: own.name, reason: validation.errors.map(entry => `${entry.path}: ${entry.reason}`).join("; ")});
      continue;
    }
    items.push({...own, _id: id, type: "action", system: {...own.system, active: true, definition: bound},
      flags: {...own.flags, wildpath: {...own.flags?.wildpath, grantedByEffect: effect.id, ...(binding ? {grantedBy: effect.parent.id} : {})}}});
  }
  return {items, refused};
}

/**
 * Makes the Action Items `effect` gives (effectGrantedItems) on `holder`, telling the user each one it refused: an effect
 * on its creature as it lands, an Item binding as it lands or as its Item reaches a new holder.
 */
export async function createEffectGrantedItems(effect, holder) {
  const {items, refused} = effectGrantedItems(effect);
  for ( const {name, reason, reasonKey} of refused ) {
    globalThis.ui?.notifications?.warn?.(noticeText(globalThis.game.i18n.format("WILDPATH.NOTICE.GrantedActionRefused",
      {effect: effect.name, name, reason: reasonKey ? globalThis.game.i18n.localize(reasonKey) : reason})));
  }
  if ( items.length ) await holder.createEmbeddedDocuments("Item", items, {keepId: true});
}

/**
 * Whether `item` (gear) lets something of it count by its attunement: `attunement` (a rule's `data.attunement`, an Action's own)
 * is `any`, attuned or not, or `unattuned`, only while it still needs attuning; without one, only once attuned (or needing none).
 * @param {{system?: {attunement?: string}}|null|undefined} item
 * @param {string|null} [attunement]
 */
export function attunementLets(item, attunement=null) {
  const waiting = item?.system?.attunement === "required";
  return (attunement === "any") || ((attunement === "unattuned") === waiting);
}

/** Whether gear a creature has yet to attune to gives it some of its rules anyway (`attunement`: attunementLets). */
export const givesUnattuned = item => (item?.system?.ruleElements ?? []).some(rule => attunementOf(rule));
const attunementOf = rule => rule?.data?.attunement ?? rule?.attunement ?? null;

/** Whether a rule counts for a reader that does not itself wait for attunement (Triggers, a Phase): not one for the other state. */
export const ruleAttuned = (rule, item) => attunementLets(item, attunementOf(rule) ?? "any");

/**
 * An Item's own rules, by its attunement (attunementLets), less those its working bindings drop (`flags.wildpath.enchantment.dropsRules`: `[{type, domain}]`,
 * each dropping the Item's rules of that type whose `data.domains` holds that domain): Mithral Armor's `{type:
 * "Modifier", domain: "speed"}` (the armor's Strength speed penalty) and `{type: "RollMode", domain: "check.stealth"}`.
 * A binding works while not disabled and not itemEffectSuppressed (flag reads only, so reading it cannot recurse
 * through a creature's Suppress rules). shortcut: an Antimagic Field does not give the dropped rules back; upgrade if a
 * field must restore an Item's mundane drawbacks.
 * Heavy Armor worn by a creature whose `armor.unhindered` Modifier is above 0 (`system.armorUnhindered`, worked out in
 * data preparation) drops its `speed` Modifiers that are not a fixed bonus: the Strength penalty, not a magic +10.
 */
export function keptItemRules(item) {
  const own = item?.system?.ruleElements ?? [];
  const rules = givesUnattuned(item) ? own.filter(rule => attunementLets(item, attunementOf(rule))) : own;
  const drops = [...(item?.effects ?? [])].filter(effect => !effect.disabled && !itemEffectSuppressed(effect))
    .flatMap(effect => effect.flags?.wildpath?.enchantment?.dropsRules ?? []);
  const unhindered = (item?.system?.armor === "heavy") && (item.actor?.system?.armorUnhindered === true);
  if ( !drops.length && !unhindered ) return rules;
  const dropped = (rule, drop) => (normalizeRuleElementType(rule?.type) === normalizeRuleElementType(drop?.type))
    && (rule?.data?.domains ?? []).includes(drop?.domain);
  const value = rule => rule.data.valueExpression ?? rule.data.value;
  const bonus = rule => Number((value(rule)?.type === "constant") ? value(rule).value : value(rule)) > 0;
  return rules.filter(rule => !drops.some(drop => dropped(rule, drop))
    && !(unhindered && dropped(rule, {type: "Modifier", domain: "speed"}) && !bonus(rule)));
}

/**
 * How an effect ends early, as `[{when, actions?}]`: a custom effect's own `endsWhen` and any row's `metadata.endsWhen`
 * together, each a string (one of EFFECT_ENDS_WHEN in action-definitions.mjs), a `{when}` object or a list of them. `effect` is
 * an applied ActiveEffect (its `flags.wildpath.conditionEffect`), a resolver entry or stored flag (`{definition,
 * metadata}`) or an Action definition's effect row (`{endsWhen, metadata}`). An applied condition has its definition's too
 * (`WILDPATH.CONDITIONS[id].endsWhen`: a fire goes out underwater), whatever gave it.
 */
export function effectEndings(effect) {
  const entry = effect?.flags?.wildpath?.conditionEffect ?? effect;
  return [entry?.definition?.endsWhen ?? entry?.endsWhen, entry?.metadata?.endsWhen,
    WILDPATH.CONDITIONS?.[effect?.system?.type]?.endsWhen].flatMap(value => [value ?? []].flat())
    .map(ending => ((typeof ending === "string") ? {when: ending} : ending)).filter(ending => ending?.when);
}

/**
 * The ending of `effect` (effectEndings) that is `when`, else null: every reader of an effect's endings asks this. One
 * narrowed to some Actions (`actions`, a predicate) is matched against `tags`, the acting Action's (actionCompletedEvent's:
 * Hide's `{when: "acts", actions: {tagsAll: ["cast", "component:verbal"]}}`), so without them it never matches.
 */
export function endsOn(effect, when, tags=[]) {
  return effectEndings(effect).find(ending => (ending.when === when) && evaluatePredicate(ending.actions ?? null, {tags}).ok) ?? null;
}

/**
 * Whether `effect` lasts only while its creature has a status it is immune to (`immunities`, condition ids): it is not
 * given at all (Fear's Fleeing on a creature Frightened never reaches).
 */
export function needsImmuneStatus(effect, immunities) {
  return effectEndings(effect).some(ending => (ending.when === "statusEnds") && ((ending.of ?? "self") === "self")
    && [ending.status].flat().every(status => immunities.includes(status)));
}

/**
 * The dice `effect` lets its creature add to a d20 test (`metadata.addDie: {faces, number?, tests?, predicate?, anyResult?}`;
 * `anyResult: true` offers them whatever the roll shows, read by the runtime's withAddedDice), worked
 * out from its giver (a bard's or sidekick's level), as `{number, faces}`. Null when it has none, it names other `tests`
 * ("attack", "check", "save"), or its `predicate` doesn't fit the roll's `context` (Inspiring Help's attack: an ally
 * beside the target). `refundOnFail` (true, or a predicate judged with the roller as `actor` and the effect as `owner`, so
 * `related` reads its giver: Unfailing Inspiration's bard) keeps the effect when the test still fails, as a test offer's.
 */
export function effectAddedDice(effect, roller, {test=null, context={}}={}) {
  const die = effect?.flags?.wildpath?.conditionEffect?.metadata?.addDie;
  if ( effect?.disabled || !die || sourceSuppressed(effect, roller) ) return null;
  if ( Array.isArray(die.tests) && !die.tests.includes(test) ) return null;
  // Its creature's conditions too, as a test offer's predicate sees them.
  if ( !evaluatePredicate(die.predicate ?? null, {conditions: [...(roller?.statuses ?? [])], ...context}).ok ) return null;
  const dice = heldDice(effect, die, roller);
  if ( !dice ) return null;
  const kept = (die.refundOnFail === true) || (Boolean(die.refundOnFail) && (typeof die.refundOnFail === "object")
    && evaluatePredicate(die.refundOnFail, {...context, actor: roller, actorSystem: roller?.system, owner: effect}).ok);
  return {...dice, ...(kept ? {refundOnFail: true} : {})};
}

/** An effect's held dice (`addDie.faces`, `number`) worked out from its giver, else its holder, as `{number, faces}`; null when unworkable. */
function heldDice(effect, die, holder) {
  const giver = effectGiverActor(effect) ?? holder;
  const faces = evaluateValueExpression(die.faces, {actor: giver, actorSystem: giver?.system});
  const number = (die.number == null) ? {ok: true, value: 1} : evaluateValueExpression(die.number, {actor: giver, actorSystem: giver?.system});
  if ( !faces.ok || !(faces.value > 0) || !number.ok || !(number.value >= 1) ) return null;
  return {number: Math.trunc(number.value), faces: faces.value};
}

/**
 * The dice `effect` lets its creature add to one creature's damage or healing from a spell it casts (`addDie.spell`: true,
 * or a predicate judged with the caster as `actor` and the effect as `owner`, so `related` reads its giver: Magical
 * Inspiration's bard), as `{number, faces}`, whatever `addDie.tests` names. Null when it has none or it does not hold.
 */
export function effectSpellDice(effect, caster) {
  const die = effect?.flags?.wildpath?.conditionEffect?.metadata?.addDie;
  if ( effect?.disabled || !die?.spell || sourceSuppressed(effect, caster) ) return null;
  if ( (die.spell !== true) && !evaluatePredicate(die.spell, {actor: caster, actorSystem: caster?.system, owner: effect}).ok ) return null;
  return heldDice(effect, die, caster);
}

/** What an effect is known by to an Action that asks for or ends it: its statuses, and the id of the Action that gave it. */
export const effectMarks = effect => [...(effect.statuses ?? []), effect.flags?.wildpath?.conditionEffect?.metadata?.actionDefinitionId ?? []].flat();

/**
 * The conditions `holder` has from `source`, as `{grappled: true}`: those whose effect names `source` (by Actor or
 * Token ref) or one of its Items (an Action it used) as where the effect came from.
 */
export function conditionsFrom(holder, source, game=globalThis.game) {
  const from = {};
  for ( const effect of effectsFrom(holder, source, game) ) for ( const id of effect.statuses ?? [] ) from[id] = true;
  return from;
}

/** Whether `holder` has `mark` from `source` (`targeting.sourceCondition`): a condition, or an effect of the Action of that id (`effectMarks`). */
export const markedBy = (holder, source, mark, game=globalThis.game) => effectsFrom(holder, source, game).some(effect => effectMarks(effect).includes(mark));

/**
 * Whether `target` reveals `detail` (`defenses`, `damage`) to `viewer`: a `Reveal` rule on an effect `viewer` applied to
 * it, or one with `toBearer` on `viewer`'s own features, gear and effects whose predicate holds for it.
 */
export function revealedTo(target, viewer, detail="defenses", game=globalThis.game) {
  return effectsFrom(target, viewer, game).some(effect => collectRuleElementContributions({ruleElements: effect.system?.ruleElements ?? [],
    context: {actor: target, actorSystem: target.system}}).contributions.reveals.includes(detail))
    || (viewer?.knownDetailsOf?.(target)?.includes(detail) ?? false);
}


/**
 * Whether an effect on an Item (an infusion, a magic item's binding) gives nothing now: its Item is not equipped or needs
 * attunement, or the binding itself needs attunement (`flags.wildpath.enchantment.attunement: "required"`, Q43: a Luck
 * Blade bound to a base Longsword, which has no attunement of its own), or the gear that brought it is not attuned on its
 * creature (`attunedWith`, that gear's id: Armor of Resistance bound to a base Plate).
 */
export function itemEffectSuppressed(effect) {
  const system = effect?.parent?.system ?? {};
  const binding = effect?.flags?.wildpath?.enchantment ?? {};
  return (system.active === false) || (system.attunement === "required") || (binding.attunement === "required")
    || (Boolean(binding.attunedWith) && (effect.parent?.actor?.items?.get?.(binding.attunedWith)?.system?.attunement !== "attuned"));
}

/** The creature whose rules a document's are: an Item's, or an effect's (on it, or on one of its Items). */
function ownerOf(document) {
  const parent = document?.parent ?? null;
  if ( parent?.documentName === "Item" ) return parent.actor ?? null;
  return (document?.documentName === "Item") ? (document.actor ?? parent) : parent;
}

const stringsOf = value => (Array.isArray(value) ? value.filter(tag => typeof tag === "string") : []);

/**
 * An Item's own source tags: an Action's tags, and `magical` for gear with a rarity. `granted`: read for an Item it
 * grants, which the armor shortcut does not cover (Dwarven Plate's reaction is suppressed).
 */
function ownItemTags(item, {granted=false}={}) {
  const system = item?.system ?? {};
  // shortcut: worn magic armor (an ArmorClass rule) and a magic Shield keep all their own rules, as the converter folds
  // the magic bonus into the base AC and their mundane rules (Strength, Stealth) sit beside the magic ones (Armor of
  // Invulnerability's Resistance stays); upgrade when the magic is rules of its own.
  const worn = !granted && ((system.armor === "shield")
    || (system.ruleElements ?? []).some(rule => normalizeRuleElementType(rule?.type) === RULE_ELEMENT_TYPES.ARMOR_CLASS));
  const magical = (item?.type === "gear") && Boolean(String(system.rarity ?? "").trim()) && !worn;
  return [...((item?.type === "action") ? stringsOf(system.definition?.tags) : []), ...(magical ? ["magical"] : [])];
}

/**
 * What a document's rules come from, as tags a `Suppress` rule's predicate is tested against (`{tags}`):
 * - an Item: an Action's tags; `magical` for gear with a rarity (not worn armor or a Shield: the shortcut above); and the
 *   tags of the Item granting it (`flags.wildpath.grantedBy`: a ring's feature, a wand's Action, magic armor's reaction);
 * - an effect: its `metadata.tags` (its Action's tags, stamped as it is committed); `spell` for one with a
 *   `metadata.spellLevel` (a spell's, committed before the stamp); a binding's Action's tags (`spell` or `magical` for
 *   one bound before they were stored); and, on an Item, that Item's tags.
 * Class features, GM-toggled conditions and concentration markers have none.
 */
export function sourceTags(document, actor=ownerOf(document)) {
  const itemTags = item => {
    const grantedBy = item?.flags?.wildpath?.grantedBy;
    const granter = grantedBy ? collectionContents(actor?.items).find(entry => (entry?.id === grantedBy) && (entry !== item)) : null;
    return [...ownItemTags(item), ...ownItemTags(granter, {granted: true})];
  };
  if ( document?.documentName !== "ActiveEffect" ) return [...new Set(itemTags(document))];
  const flags = document.flags?.wildpath ?? {};
  const metadata = flags.conditionEffect?.metadata ?? {};
  const binding = flags.enchantment;
  const leveled = (metadata.spellLevel != null) && Number.isFinite(Number(metadata.spellLevel));
  return [...new Set([...stringsOf(metadata.tags), ...(leveled ? ["spell"] : []),
    // A binding's creating Action's tags (`binding.tags`); one written before them, `spell` or `magical`.
    ...(binding ? (Array.isArray(binding.tags) ? stringsOf(binding.tags) : [(binding.spellLevel != null) ? "spell" : "magical"]) : []),
    ...((document.parent?.documentName === "Item") ? itemTags(document.parent) : [])])];
}

/**
 * The effects on its creature that `given`, a condition with `endsMagic` (Wet), ends as it is given: magic, by its source's tags
 * (sourceTags), that gives one of those statuses. One that watches a spell's own marker (`statusEnds`: the sleep a failed repeat of its
 * save brings) is that spell's and has its endings too. Hiding, a feature's effect and the GM's own have no such tag, and a
 * creature at 0 Hit Points stays down.
 */
export function magicEndedBy(given) {
  const {endsMagic} = WILDPATH.CONDITIONS[given?.system?.type] ?? {};
  const actor = given?.parent;
  if ( !endsMagic || !actor?.effects || given.disabled || given.isSuppressed ) return [];
  const effects = collectionContents(actor.effects).filter(effect => effect.id !== given.id);
  const gives = (effect, statuses) => [effect.system?.type, ...(effect.statuses ?? [])].some(status => statuses.includes(status));
  const down = Number(actor.system?.resources?.health?.value) <= 0;
  return effects.filter(effect => endsMagic.some(({status, endsWhen}) => {
    if ( !gives(effect, [status]) || (down && (status === "unconscious")) ) return false;
    const watched = effectEndings(effect).filter(ending => (ending.when === "statusEnds") && ((ending.of ?? "self") === "self")).flatMap(ending => ending.status);
    const watchedOnes = effects.filter(other => (other !== effect) && gives(other, watched));
    const magic = each => sourceTags(each).some(tag => ["spell", "magical"].includes(tag));
    // Every one it watches: a poison's sleep that lasts while Poisoned is no magic because a spell poisoned its creature too.
    return (magic(effect) || (watchedOnes.length && watchedOnes.every(magic))) && (!endsWhen || [effect, ...watchedOnes].some(each => endsOn(each, endsWhen)));
  }));
}

/** Whether a document carries a `Suppress` rule: one never silences itself, nor another (two Antimagic Fields). */
export function carriesSuppress(document) {
  return (document?.system?.ruleElements ?? []).some(rule => normalizeRuleElementType(rule?.type) === RULE_ELEMENT_TYPES.SUPPRESS);
}

/**
 * Whether a document's rules count for nothing now: a `Suppress` rule its creature holds (`suppressingRules`) matches its
 * source tags (an Antimagic Field's `{tagsAny: ["spell", "magical"]}`). Never one that itself carries a Suppress.
 */
export function sourceSuppressed(document, actor=ownerOf(document)) {
  const suppressions = actor?.suppressingRules?.() ?? [];
  if ( !suppressions.length || carriesSuppress(document) ) return false;
  const tags = sourceTags(document, actor);
  return suppressions.some(entry => evaluatePredicate(entry.actions, {tags}).ok);
}

/** Whether an Item's rules and rule flags count: it is active (gear: equipped) and not suppressed (sourceSuppressed). */
export function itemCounts(item, actor=ownerOf(item)) {
  return (item?.system?.active !== false) && !sourceSuppressed(item, actor);
}

/** The endings (`endsWhen`) `item` brings about now, or once `gone`: put away, only `itemGone`; unattuned or gone, `itemLost` too. */
export function itemEndings(item, gone=false) {
  if ( gone || (item?.system?.attunement === "required") ) return ["itemGone", "itemLost"];
  return (item?.system?.active === false) ? ["itemGone"] : [];
}

/**
 * What a creature's summoner's `SummonRules` give it (Actor#summonOwners) and what the place it stands in and its fight do
 * (Actor#placeOwners), and the auras around it (Actor#standingAuraOwners), as rule owners like its Items, whose Triggers the
 * automation and reaction adapters read: `summon-<id of the summoner's Item or effect>-<place>` (one Item may give several),
 * `place-<id of the Scene, Region or combat>` and `aura-<its bearer's Token>-<the aura>`, no document of its creature's.
 */
export function summonedOwners(actor) {
  return [...(actor?.summonOwners?.() ?? []).map(({ruleElements=[], source}, index) => ({id: `summon-${source?.id ?? "rules"}-${index}`, type: "summon-rules",
    name: source?.name ?? "", source, system: {ruleElements}})),
  ...(actor?.placeOwners?.() ?? []).map(({ruleElements, source}) => ({id: `place-${source.id}`, type: "place-rules", name: source.name, system: {ruleElements}})),
  ...(actor?.standingAuraOwners?.() ?? []).map(({ruleElements, source}) => ({id: `aura-${source.bearerTokenId ?? "own"}-${source.parent?.id ?? ""}-${source.aura}`,
    type: "aura-rules", name: source.parent?.name ?? "", source, system: {ruleElements}}))];
}

/** The Item a rule owner is or, for an effect on an Item, is on; null for an effect on a creature. */
export const itemOfOwner = owner => (owner?.documentName !== "ActiveEffect") ? owner
  : ((owner.parent?.documentName === "Item") ? owner.parent : null);

/**
 * `definition` as `owner` (the Item it is on, or an effect on an Item) runs it, with the gear it comes from (an Action's
 * `grantedBy`, else the Item itself) named in every effect row or summon ending with it (`endsWhen`: `itemGone`, `itemLost`), however deep, as
 * `metadata.fromItem`: endEffectsWithItem finds them by it wherever they landed. Itself when it has none. What it `enchant`s an
 * Item with is left alone: that comes from the Item it is put on (Flame Tongue's flames), and is named when used from there.
 */
export function withCarrier(definition, owner) {
  if ( !definition || !/"item(?:Gone|Lost)"/.test(JSON.stringify(definition)) ) return definition;
  const item = itemOfOwner(owner);
  const gear = item?.actor?.items?.get?.(item.flags?.wildpath?.grantedBy) ?? item;
  if ( !gear?.uuid ) return definition;
  const named = value => {
    if ( Array.isArray(value) ) return value.map(named);
    if ( !value || (typeof value !== "object") ) return value;
    const entry = Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, (key === "enchant") ? inner : named(inner)]));
    return (endsOn(entry, "itemGone") || endsOn(entry, "itemLost")) ? {...entry, metadata: {fromItem: gear.uuid, ...entry.metadata}} : entry;
  };
  return named(definition);
}

/** The unidentified Item that hides `item` from players: itself, or the one that granted it; null when none does. */
export function hiddenBy(item) {
  return [item, item?.actor?.items?.get?.(item?.flags?.wildpath?.grantedBy)].find(each =>
    ["gear", "action"].includes(each?.type) && (each._source?.system?.identified === false)) ?? null;
}

/**
 * What players see an unidentified magic item, or what it granted, called (as WildPathItem names it to them); null for any other.
 * An aura's rules, and those a summoner gives (summonedOwners), are called as the Item giving them is.
 */
export function unidentifiedName(item) {
  const hidden = hiddenBy(item);
  if ( !hidden ) return ((item?.type === "aura-rules") && item.source?.parent?.shownName)
    || ((item?.type === "summon-rules") && item.source?.shownName) || null;
  return (hidden._source.system.unidentified?.name || (globalThis.game?.i18n?.localize?.("WILDPATH.ITEM.Unidentified") ?? ""));
}

/** An Item's name in what everyone reads (a card, a refusal), also when the GM's client writes it. */
export const shownName = item => unidentifiedName(item) ?? item?.name ?? "";

/**
 * `definition` as players may read of it while `item`, whose it is, is unidentified: its label, and its Item's real name
 * wherever a part of it (an effect, a choice, a Trigger's Action) is named after it. Itself when it is not hidden.
 * `option`: its label keeps what stands in brackets, which tells two Actions of one Item apart ("Cut Off a Head").
 */
export function withHiddenName(definition, item, {option=false}={}) {
  const shown = unidentifiedName(item);
  if ( !definition || (shown === null) ) return definition;
  // "Dagger of Venom (attack) (Thrown)" and "Staff of Fire: Fireball" are named after the object before it.
  const real = String(item._source?.name ?? item.name ?? "").replace(/\s*[(:].*$/u, "");
  const copy = JSON.parse(JSON.stringify(definition, (key, value) => (real && ["name", "label"].includes(key) && (typeof value === "string"))
    ? value.replaceAll(real, () => shown) : value));
  return {...copy, label: shown + ((option && copy.label?.match(/\s\(.*\)$/u)?.[0]) || "")};
}

/** The Action a Trigger of `owner` carries (`data.action`), as it runs or is offered: withCarrier, under the name players may read. */
export const carriedAction = (action, owner) => withHiddenName(withCarrier(action, owner), itemOfOwner(owner), {option: true});

/**
 * The keys of an Item's bindings (`flags.wildpath.enchantment.key`) that give their benefits now: enabled and not
 * suppressed (its Item equipped, and attuned when it needs it).
 */
export function workingEnchantmentKeys(item) {
  return [...(item?.effects ?? [])].filter(effect => effect.flags?.wildpath?.enchantment?.key && !effect.disabled && !effect.isSuppressed)
    .map(effect => String(effect.flags.wildpath.enchantment.key));
}

/**
 * 2024: the magic items a creature attunes to at once before its `attunement.max` Modifiers raise it. A converted
 * "attune to up to N" stores N less this (an `upgrade` Modifier), so both read this one base.
 */
export const ATTUNEMENT_SLOTS = 3;

/** What a creature is attuned to, its Items and the bindings on them, as `{item, groups}`: the data of each `AttunementGroup` it has. */
const attunedThings = items => [...(items ?? [])].flatMap(item => [...((item.system?.attunement === "attuned") ? [attunable(item)] : []),
  ...[...(item.effects ?? [])].filter(effect => effect.flags?.wildpath?.enchantment?.attunement === "attuned").map(effect => attunable(item, effect))]);
const attunable = (item, binding=null) => ({item, groups: rulesOfType(binding ?? item, RULE_ELEMENT_TYPES.ATTUNEMENT_GROUP)
  .filter(rule => evaluateRuleElement(rule, {}).ok).map(rule => rule.data)});

/**
 * How many of a creature's attunement slots these fill: its attuned Items and the attuned bindings on its Items, those of a
 * group that `shares` as one, less those in slots of their group alone (`slotsOf`: how many a group has).
 * shortcut: a thing of several groups with slots takes the first free one; match them exactly if a table meets that.
 */
export function attunedCount(items, slotsOf=() => 0, more=[]) {
  const units = new Map();
  for ( const thing of [...attunedThings(items), ...more] ) {
    const key = thing.groups.find(({shares}) => shares)?.group ?? thing;
    units.set(key, new Set([...(units.get(key) ?? []), ...thing.groups.map(({group}) => group)]));
  }
  const free = {};
  return [...units.values()].sort((a, b) => a.size - b.size).filter(groups => {
    const own = [...groups].find(group => (free[group] ??= slotsOf(group)) > 0);
    if ( own ) free[own]--;
    return !own;
  }).length;
}

/**
 * Why `actor` can't attune to `item` (or to `binding` on it) beside what it is attuned to, as a WILDPATH.SHEET key and its
 * data, or null: one of a `single` group with another of that group, or no slot left (three, and more with its rules'
 * `attunement.max` Modifiers; those on `attunement.max.<group>` for that group alone).
 */
export function attunementRefusal(item, actor, binding=null) {
  const slots = domain => Math.trunc(Number(actor.getStatistic?.(domain)?.totalModifier)) || 0;
  const wanted = attunable(item, binding);
  const rival = attunedThings(actor.items).find(({groups}) => groups.some(own => wanted.groups.some(({group, single}) => (group === own.group) && (single || own.single))));
  if ( rival ) return {key: "AttuneSingle", data: {name: item.name, other: rival.item.name}};
  const max = ATTUNEMENT_SLOTS + slots("attunement.max"), slotsOf = group => slots(`attunement.max.${group}`);
  const filled = attunedCount(actor.items, slotsOf, [wanted]);
  return ((filled > max) && (filled > attunedCount(actor.items, slotsOf))) ? {key: "AttuneLimit", data: {max}} : null;
}

/**
 * The `Unremovable` rules that hold `item` to `actor` now, its own and those of its working bindings: worn, and attuned if it needs that
 * (or as the rule's `attunement` says); attuned to, also when not worn.
 */
export function unremovable(item, actor=item?.actor ?? null) {
  if ( !actor || ((item?.system?.active === false) && (item.system.attunement !== "attuned")) ) return [];
  const context = {actor, actorSystem: actor.system, item, conditions: [...(actor.statuses ?? [])]};
  return [item, ...[...(item?.effects ?? [])].filter(effect => !effect.disabled && !itemEffectSuppressed(effect))]
    .flatMap(owner => rulesOfType(owner, RULE_ELEMENT_TYPES.UNREMOVABLE))
    .filter(rule => attunementLets(item, attunementOf(rule)) && evaluateRuleElement(rule, context).active);
}

/** The Items of `actor` that ending effects tagged one of `tags` frees (`Unremovable`'s `tags`), each with the update that does. */
export function freedItems(actor, tags) {
  return [...(actor?.items ?? [])].flatMap(item => {
    const rules = unremovable(item, actor);
    if ( !rules.some(rule => rule.data?.tags?.some(tag => tags.has(tag))) ) return [];
    // Without its attunement it can come off; what would hold it even then comes off now.
    const attuned = item.system.attunement === "attuned";
    return [{item, changes: {...(attuned ? {"system.attunement": "required"} : {}),
      ...((!attuned || rules.some(rule => attunementOf(rule))) ? {"system.active": false} : {})}}];
  });
}

/**
 * What a creature lacks to attune to `item` (or to `binding`, an effect on it with its own attunement), in the words of
 * each `AttunementRequirement` it does not meet: rule-elements.mjs says what one holds. One with nothing the system can
 * check is never met here: the GM attunes the creature. An invalid one is not met either.
 */
export function unmetAttunement(item, actor, binding=null) {
  return attunementRequirements(item, binding).filter(rule => !meetsAttunement(rule, actor)).map(rule => String(rule.data?.label ?? "?"));
}

/** The `AttunementRequirement` rules of an Item, or of a binding on it. */
export function attunementRequirements(item, binding=null) {
  return rulesOfType(binding ?? item, RULE_ELEMENT_TYPES.ATTUNEMENT_REQUIREMENT);
}

/** The enabled rules of `type` a document stores. */
const rulesOfType = (document, type) => (document?.system?.ruleElements ?? []).filter(rule => (rule?.enabled !== false)
  && (normalizeRuleElementType(rule?.type) === type));

const speciesSlug = text => String(text ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-");

/** What names a creature's species, slugged: the sheet's text, and each species Item's identifier, source identifier and name. */
const speciesKinds = actor => [actor?.system?.details?.ancestry, ...[...(actor?.items ?? [])].filter(item => item.type === "species")
  .flatMap(item => [item.system?.identifier, item.flags?.wildpath?.source?.identifier, item.name])].map(speciesSlug).filter(Boolean);

/**
 * A creature's species as facts a predicate reads (`targetSpecies.elf`): each name of it and each word of one ("elf-high": elf,
 * high), so "elf" is any elf; a half-elf is `half-elf` alone. A stat block's is its subtype. A name with no Latin letter or
 * digit names none.
 */
export function speciesFacts(actor) {
  const {subtype, subtypes=[]} = actor?.system?.details ?? {};
  const kinds = [...speciesKinds(actor), ...[subtype, ...subtypes].map(speciesSlug)].filter(Boolean);
  return Object.fromEntries(kinds.flatMap(kind => [kind, ...(kind.match(/half-[a-z0-9]+|[a-z0-9]+/g) ?? [])]).map(word => [word, true]));
}

function meetsAttunement(rule, actor) {
  const {classes, species, spellcaster, ability, score, requires} = rule.data ?? {};
  if ( rule.predicate || !evaluateRuleElement(rule, {}).ok ) return false;
  const system = actor?.system ?? {}, items = [...(actor?.items ?? [])];
  const context = {actor, actorSystem: system, conditions: [...(actor?.statuses ?? [])]};
  const named = speciesSlug;
  // "elf" is any elf: a species' own identifier or name ("elf-high", "High Elf"), or the sheet's text; a half-elf is its own.
  const kinds = speciesKinds(actor).map(kind => `-${kind}-`);
  const tests = [
    classes && classes.some(name => evaluatePredicate({any: [{classLevel: {class: name}}, {classLevel: {class: named(name)}}]}, context).ok),
    species && species.some(name => kinds.some(kind => new RegExp(`(?<!-half)-${named(name)}-`).test(kind))),
    spellcaster && castsSpells(system, items),
    ability && (Number(system.abilities?.[ability]?.value) >= score),
    requires && evaluatePredicate(requires, context).ok
  ].filter(test => test !== undefined);
  return (tests.length > 0) && tests.every(Boolean);
}

/** A spellcaster (2024 attunement): it casts a spell by its own classes or features, not by a magic item's. */
function castsSpells(system, items) {
  const byGear = item => items.find(other => other.id && (other.id === item.flags?.wildpath?.grantedBy))?.type === "gear";
  return (system.classes ?? []).some(entry => (entry.spellcasting?.progression ?? "none") !== "none")
    || items.some(item => (item.type === "action") && (item.system?.definition?.tags ?? []).includes("spell") && !byGear(item));
}

/**
 * What a copy of `item` handed to another creature changes (Q107 (a)'s default): attunement belongs to a creature, so the
 * Item and each binding on it that was attuned needs attuning again. `{system, effects}` for `item.update` and
 * `updateEmbeddedDocuments("ActiveEffect")`, each null or empty when nothing was attuned.
 */
export function unattunedOnArrival(item) {
  return {system: (item?.system?.attunement === "attuned") ? {"system.attunement": "required"} : null,
    effects: [...(item?.effects ?? [])].filter(effect => effect.flags?.wildpath?.enchantment?.attunement === "attuned")
      .map(effect => ({_id: effect.id, "flags.wildpath.enchantment.attunement": "required"}))};
}

/** Rules already bound to their host Item, by their rules array (so each read doesn't bind them again). */
const HOSTED = new WeakMap();

/**
 * An effect's rules, `{{host}}` in them bound to the Item holding the effect (an infusion's `weapon:{{host}}`: that
 * weapon's attacks), so they follow the Item wherever it goes.
 */
export function hostedRules(effect) {
  const rules = effect?.system?.ruleElements ?? [];
  const host = (effect?.parent?.documentName === "Item") ? effect.parent.id : null;
  if ( !host || !rules.length ) return rules;
  const cached = HOSTED.get(rules);
  if ( cached?.host === host ) return cached.rules;
  const bound = JSON.parse(JSON.stringify(rules).replaceAll("{{host}}", host));
  HOSTED.set(rules, {host, rules: bound});
  return bound;
}
