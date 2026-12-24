import {validateActionDefinition} from "../../module/helpers/action-definitions.mjs";
import {ruleIssues} from "../../module/helpers/rule-builder.mjs";
import {gearOf, slugify, stableId} from "./dnd5e-to-wildpath.mjs";
import {nameKey} from "./saddlebag-to-dnd5e.mjs";
import {ACTIVATED_READERS} from "./item-text/activated.mjs";
import {activationOf, chargesOf, diceOf, isItself, plain, sentencesOf, useLimitOf, W} from "./item-text/parse.mjs";
import {PASSIVE_READERS} from "./item-text/passive.mjs";
import {TRIGGERED_READERS} from "./item-text/triggered.mjs";

/**
 * What a third-party item's own sentences say beyond its converted data (docs/development/content-packs.md "Item text"):
 * the text is cut into clauses, each still unread one is offered to its family's readers, and what they read whole is
 * folded into the item's converted documents. A wrong rule is worse than none: anything ambiguous stays by hand.
 */

export const READERS = Object.freeze({passive: PASSIVE_READERS, triggered: TRIGGERED_READERS, activated: ACTIVATED_READERS});

const PHYSICAL = new Set(["weapon", "equipment", "consumable", "tool", "loot", "container"]);
/** Properties that are not simply had or used: never offered. */
const NOT_OFFERED = /^(?:curse|sentience|personality|flaw|ideal|bond|quirk|destroying\b.*|random properties)$/i;
const BY_HAND = /^not automated/;
const ECONOMY = new Set(["action", "bonus-action", "reaction"]);

/** Words a sentence with a rule in it uses; one with none of them is description. Wide on purpose: what it wrongly keeps only stays by hand. */
const MECHANICAL = new RegExp(String.raw`\d|\b(?:you (?:can|may|must|have|gain|are|take|know|don't|lose|also|become|regain|ignore|count)|can't|cannot|must|only|until|while|unless|instead|if|when(?:ever)?|dis?advantage|advantage|resistance|immun\w+|vulnerab\w+|saving|save|check|action|reaction|charges?|feet|damage|hit points?|spells?|cast|speed|bonus|proficien\w+|creatures?|target|light|teleport\w*|turn|round|minute|hour|day|dawn|dusk|rest|summon\w*|destroyed|effect|property|properties|benefits?|${W.CONDITION})\b`, "i");

const WEARING = "(?:wear(?:ing)?|hold(?:ing)?|carry(?:ing)?|wield(?:ing)?|attuned to)";
const WORN = `(?:while|when|as long as) (?:you(?:'re| are)? )?${WEARING}(?: (?:or|and) ${WEARING})? ${W.THING}`;
const WORN_FIRST = new RegExp(`^(?:In addition, |Additionally, |Also, )?(?:${WORN}, )?`, "i");
const WORN_LAST = new RegExp(` ${WORN}$`, "i");
const WORN_INSIDE = new RegExp(` ${WORN}(?=[,.]| to | you )`, "i");
const WORN_ANY = new RegExp(`${WORN}(?=[,.:]| to | and | you |$)`, "i");
/** A text without its wearing, which stays when what is worn isn't simply the item. */
const unworn = (text, name, ...patterns) => patterns.reduce((left, pattern) => left.replace(pattern, said => ((!WORN_ANY.test(said) || isItself(said, name)) ? "" : said)), text);
/** What limits a whole sentence: one with it is never cut into parts. */
const LIMITS = /\b(?:if|while|when(?:ever)?|until|for (?:up to )?\d|unless|during|as long as|once|only|provided|except|against (?:a|an|the|that|this)\b|this|that|those|these|instead|chosen|choose|choice|equal to)\b/i;
/** A sentence about the one before it: never read alone, nor the one before it without it. */
const CONTINUES = /^(?:Th(?:is|ese|at|ose|ey|en)\b|It(?:s|'s)?\b|Otherwise|However|If you do\b|When(?:ever)? you do\b|You (?:lose|can't|must|choose|then)\b|On an? |Each |For the duration|During |Only |At the end|The (?:benefit|effect|bonus|property|duration|damage|target|creature|DC)s?\b|Any |A |An )/;
/** What takes the sentence before it back, in whatever words: it stays with it, for its readers to refuse. */
const DENIES = /\b(?:however|no|not|never|nor|loses?)\b|n't\b/i;
/** What speaks of every benefit its paragraph gave so far, not only of the last. */
const REACHES_BACK = /^However\b|^You (?:can|can't|cannot|must)\b.*\bin this way\b/i;
const HAPPENS = /^(?:In addition, |Additionally, |Also, )?(?:(?:when(?:ever)?|each time|the first time|once (?:on|per|each|a)\b|at the (?:start|end) of|immediately after)\b|if you (?:hit|roll|take|make|move|reduce|score|miss|fail|succeed|are)\b)/i;
const WHEN_WORN = new RegExp(`^(?:In addition, |Additionally, |Also, )?when ${WEARING} `, "i");
const LASTING = /\b(?:for (?:up to )?(?:\d+|one) |until\b|transform|duration|becomes?\b|activate|ignite|command word)/i;
const APART = /^(?:In addition|Additionally|Alternatively)\b/;
const LIMIT_SENTENCE = /^(?:Once\b|After\b|This (?:property|ability|effect)|The [\w' ]{1,40}? can't|You can(?:'t| use this)|It can't|A \w+ can't)/;

/** An item's text by its properties, in order: `[{property, lines: [{text, list}]}]`; its type line and its flavour text left out. */
function propertiesOf(html) {
  const lines = String(html ?? "").replace(/<table\b.*?<\/table>/gis, "\n• (table)\n").replace(/<li\b[^>]*>/gi, "\n• ").replace(/<h\d[^>]*>(.*?)<\/h\d>/gis, "\n<strong>$1</strong>\n")
    .replace(/<\/?(?:p|div|section|ul|ol|br|hr|article|blockquote)\b[^>]*>|<\/li>/gi, "\n").split("\n");
  const properties = [{property: "", lines: []}];
  for ( const line of lines ) {
    const list = line.startsWith("• "), own = list ? line.slice(2) : line;
    const [all, open, name] = /^\s*((?:<(?:strong|em|b|i)>\s*)+)([^<]{1,70}?)\s*(?:<\/(?:strong|em|b|i)>\s*)+[.:]?/i.exec(own) ?? [];
    const headed = all && /strong|<b>/i.test(open) && (/[.:]\s*$/.test(name) || /[.:]$/.test(all.trim()) || !plain(own.slice(all.length)));
    if ( headed && /^flavou?r\b/i.test(plain(name)) ) break;
    if ( headed ) properties.push({property: plain(name).replace(/[.:]+$/, ""), lines: []});
    const text = plain(headed ? own.slice(all.length) : own).replace(/^\(requires attunement[^)]*\)\s*/i, "");
    if ( !text || (!headed && /^(?:<em>|<i>)/.test(own.trim()) && /\b(?:common|uncommon|rare|legendary|artifact|rarity varies)\b/i.test(text) && !/\. /.test(text)) ) continue;
    properties.at(-1).lines.push({text, list});
  }
  return properties;
}

/** One sentence as the sentences it joins: "While holding it, you have X and can use an action to Y" is two. */
function unjoined(sentence) {
  const [, worn, had, use] = new RegExp(`^((?:${WORN}, )?)(you (?:have|gain|are) (?:(?! can ).)+?),? and (?:you )?(can (?:also )?use an? (?:bonus )?action .+)$`, "i").exec(sentence) ?? [];
  return (use && !LIMITS.test(had)) ? [`${worn}${had}.`, `${worn}you ${use}`] : [sentence];
}

/**
 * An item's text as clauses: `[{property, kind, text, offered, ...}]`, `kind` "passive" | "triggered" | "activated".
 * - passive: one part of a sentence, "you" its subject, the wearing left out ("you have resistance to cold damage").
 * - triggered: what happens and what follows (`said`: without the wearing), with `cost` (its "reaction" or "bonus-action") and `charges` when its words say so.
 * - activated: a use, with `cost`, `charges`, `limit` and `outcome`, its words after them; no `outcome` when they can't be told apart.
 * `covered`: whether a sentence is told by the item's converted data already. `name`: the item's.
 */
export function clausesOf(html, {covered=() => false, name=""}={}) {
  const clauses = [];
  const chosen = /\bchoose one of the following\b|\bdepends? on (?:where|which|how)\b/i.test(plain(html));
  for ( const {property, lines} of propertiesOf(html) ) {
    const offered = !NOT_OFFERED.test(property) && !(chosen && property);
    // "You gain the following benefits:" and no other condition: what its lines give is had as simply as if each said so.
    let benefits = false, headed = false;
    let current = null;
    const start = (kind, text, data={}) => {
      // Under a property's name its holder may have it only in a form or a state named elsewhere, unless it says it is worn.
      const worn = !property || benefits || new RegExp(WORN, "i").test(text);
      current = {property, kind, text, offered: offered && ((kind !== "passive") || worn), ...data}; clauses.push(current);
    };
    for ( const {text: line, list} of lines ) {
      const from = clauses.length;
      if ( benefits && !list && !/^You (?:have|gain|are|can)\b|^Your\b/.test(line) ) benefits = false;
      for ( const sentence of sentencesOf(line).flatMap(unjoined) ) {
        if ( new RegExp(`^(?:${WORN}, )?you (?:gain|have) the following (?:benefits|properties|effects|traits):$`, "i").test(sentence) && (!property || new RegExp(WORN, "i").test(sentence))
          && (!WORN_ANY.test(sentence) || isItself(WORN_ANY.exec(sentence)[0], name)) ) { benefits = true; current = null; continue; }
        if ( /:$/.test(sentence) ) headed = true;
        if ( (list || headed) && current && !benefits ) { current.text += ` ${sentence}`; current.listed = true; continue; }
        if ( covered(sentence) || (!MECHANICAL.test(sentence) && !(current && CONTINUES.test(sentence) && DENIES.test(sentence))) ) continue;
        const limit = LIMIT_SENTENCE.test(sentence) ? useLimitOf(sentence) : null;
        if ( limit && current && (current.kind !== "passive") && !current.limit ) { current.limit = limit; continue; }
        const used = activationOf(sentence);
        const happens = HAPPENS.test(sentence) && !WHEN_WORN.test(sentence) && !/^When(?:ever)? (?:you do|this|that|it)\b/i.test(sentence);
        const inUse = current && (current.kind !== "passive");
        if ( current && !inUse && !used && !happens && REACHES_BACK.test(sentence) ) {
          while ( (clauses.length > from + 1) && (clauses.at(-2).kind === "passive") ) { const {text} = clauses.pop(); clauses.at(-1).text += ` ${text}`; }
          current = clauses.at(-1);
          current.text += ` ${sentence}`;
          continue;
        }
        // What follows a lasting use may hold only while it lasts, so it stays with it.
        const bound = (current?.kind === "activated") && LASTING.test(current.text);
        const apart = APART.test(sentence) || new RegExp(`^${WORN}, `, "i").test(sentence);
        if ( used && !(inUse && CONTINUES.test(sentence)) ) start((happens || /\bwhen(?:ever)? (?:you|a|an|another)\b/i.test(sentence.slice(0, used.index)) || (used.cost === "reaction")) ? "triggered" : "activated", sentence, {cost: used.cost, ...(chargesOf(sentence) ? {charges: chargesOf(sentence)} : {})});
        else if ( happens && !bound && (!inUse || apart || /^When(?:ever)? you (?:hit|roll)\b/i.test(sentence)) ) start("triggered", sentence, chargesOf(sentence) ? {charges: chargesOf(sentence)} : {});
        else if ( current && (bound || (inUse && !apart) || CONTINUES.test(sentence)) ) current.text += ` ${sentence}`;
        else start("passive", sentence);
      }
    }
  }
  return clauses.flatMap(clause => ((clause.kind === "passive") ? partsOf(clause, name) : [(clause.kind === "activated") ? withOutcome(clause, name)
    : {...clause, said: unworn(clause.text, name, WORN_FIRST, WORN_INSIDE)}]));
}

/** A passive sentence as its parts, each with "you" its subject; whole when anything limits it. */
function partsOf(clause, name) {
  const text = unworn(clause.text.replace(/\.$/, ""), name, WORN_FIRST, WORN_LAST);
  const own = text.replace(/^You\b/, "you");
  if ( !/^you /.test(own) || LIMITS.test(own) || /\. /.test(own) ) return [{...clause, text: own}];
  return own.split(/,? and (?=you )|, (?=you )|,? and (?=(?:have|gain|are|can(?! hover\b)|can't|know|ignore) )/).map(part => ({...clause, text: /^you /.test(part) ? part : `you ${part}`}));
}

const COST = "(?:magic action|bonus action|action)";
const SPEND = "expend(?:ing)? [^.,]{1,50}?charges?";
const USED = new RegExp(`^(?:In addition, |Additionally, |Alternatively, )?(?:${WORN}, )?(?:you can (?:use|take) an? ${COST}(?: ${WORN})?|as an? ${COST}(?: ${WORN})?, you can|you can(?= ${SPEND} as an? ${COST}))`
  + `(?:(?: (?:to|and))? ${SPEND}(?: as an? ${COST})?)?(?: (?:to|and))?(?: speak (?:its|the [\\w' ]{1,30}?) command word,?(?: (?:to|and|causing it to))?)? (?=\\S)`, "i");
/** An activated clause with its `outcome`: the words after its cost, its charges and its command word. Variable charges give `scaled` instead. */
function withOutcome(clause, name) {
  const lead = USED.exec(clause.text)?.[0], worn = WORN_ANY.exec(lead ?? "")?.[0];
  if ( !lead || (worn && !isItself(worn, name)) ) return clause;
  const [first, ...more] = sentencesOf(clause.text.slice(lead.length));
  const outcome = [unworn(first, name, new RegExp(` ${WORN}(?=\\.$)`, "i")), ...more].join(" ");
  return {...clause, [(clause.charges?.more || clause.charges?.max) ? "scaled" : "outcome"]: outcome};
}

/* -------------------------------------------- */

const notesOf = item => item.flags?.wildpath?.conversion?.notes ?? [];
const poolsOf = items => new Map(items.flatMap(item => item.system?.ruleElements ?? []).filter(rule => rule.type === "GrantResource").map(rule => [rule.data.resourceId, rule.data]));
/** The spells an Action casts, by its tags. */
const spellsOf = item => (item.system.definition.tags ?? []).filter(tag => tag.startsWith("spell:")).map(tag => tag.slice(6));
const maximumOf = pool => pool?.maximum?.value ?? pool?.maximum;
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Whether the item's converted data already tells a sentence: its charges, its last charge, its bonus to attack and damage. */
function coveredBy(items) {
  const pools = poolsOf(items), rules = items.flatMap(item => item.system?.ruleElements ?? []);
  const lastCharge = rules.some(rule => String(rule.id).endsWith("-last-charge"));
  const parts = items.flatMap(item => item.system?.definition?.damage ?? []);
  let rolled = false;
  return sentence => {
    const charges = /^(?:The|This|It|Your)\b[^.,]{0,50}? (?:has|have|holds?|contains?) (\d+) charges(?: for the following properties)?(?:[.,:]| and regains?\b| which)/i.exec(sentence);
    if ( charges ) return [...pools.values()].some(pool => maximumOf(pool) === Number(charges[1])) && !/\b(?:you can|must|if|when)\b/i.test(sentence);
    if ( /^(?:The|This|It|Your)\b[^.,]{0,50}? regains? [^.,]{1,40}? charges? (?:(?:daily|each day|every day) )?at (?:dawn|dusk|midnight|sunset|sunrise)\.?$/i.test(sentence) ) return pools.size > 0;
    if ( /^If you expend the (?:[\w']+ )?last charge/i.test(sentence) ) return (rolled = lastCharge);
    if ( rolled && /^On a (?:1|20), /.test(sentence) ) return true;
    rolled = false;
    // Damage every hit deals is its attacks' own already, or offered on them.
    const extra = new RegExp(`^(?:In addition, )?When you hit (?:a (?:creature|target) )?with (?:an attack using )?(?:this|the|it)(?: magic)?(?: [\\w-]+)?, (?:the target|it|that target) (?:takes|deals) an (?:extra|additional) (${W.DICE}) (${W.DAMAGE}) damage\\.?$`, "i").exec(sentence);
    if ( extra ) return parts.some(part => (part.damageType === extra[2].toLowerCase()) && same(part.expression, diceOf(extra[1])));
    const bonus = /^(?:While \w+ (?:this|the|it)[^,.]{0,30}, )?You (?:gain|have) a \+(\d) bonus to (?:the )?attack and damage rolls (?:you make |made )?with (?:this|it|the)(?: magic)?(?: [\w-]+)?\.?$/i.exec(sentence);
    return Boolean(bonus) && ["attack", "damage"].every(domain => rules.some(rule => (rule.type === "Modifier") && (rule.data.value === Number(bonus[1])) && rule.data.domains?.includes(domain)));
  };
}

/** A rule less what the item's rules give already, or null when that is all of it. Another value of one the item has is left as it has it. */
function newPart(rule, held) {
  const alike = held.filter(own => (own.type === rule.type) && same(own.predicate, rule.predicate));
  const less = (key, had) => { const left = rule.data[key].filter(entry => !had.includes(entry)); return left.length ? {...rule, data: {...rule.data, [key]: left}} : null; };
  if ( (rule.type === "Modifier") && rule.data.domains?.includes("defense.ac") && held.some(own => own.type === "ArmorClass") ) return null;
  for ( const key of ["damageTypes", "conditions"] ) if ( Array.isArray(rule.data[key]) ) return less(key, alike.flatMap(own => own.data[key] ?? []));
  if ( ["RollMode", "Modifier"].includes(rule.type) ) return less("domains", alike.filter(own => own.data.mode === rule.data.mode).flatMap(own => own.data.domains ?? []));
  return alike.some(own => same(own.data, rule.data) || (own.data.natural && (own.data.natural === rule.data.natural))
    || ["mode", "sense", "ability", "language"].some(key => rule.data[key] && (own.data[key] === rule.data[key]))) ? null : rule;
}

/** Each activated or triggered clause's Action: the one of its cost, charges and name. None when two could be, or two clauses claim one. */
function actionsFor(clauses, items) {
  const pools = poolsOf(items), actions = items.filter(item => item.type === "action");
  const fits = (clause, {system: {definition}}) => {
    const costs = definition.costs?.allOf ?? [], spent = costs.filter(cost => !ECONOMY.has(cost.capability));
    if ( !same(costs.filter(cost => ECONOMY.has(cost.capability)).map(cost => cost.capability), clause.cost ? [clause.cost] : []) || (spent.length > 1) ) return false;
    if ( clause.charges ) return (spent[0]?.amount === clause.charges.value);
    return !spent.length || (maximumOf(pools.get(spent[0].capability)) === 1) || Boolean(clause.limit && (spent[0].amount === 1) && (String(maximumOf(pools.get(spent[0].capability))) === clause.limit.max));
  };
  const named = (clause, item) => (clause.property && nameKey(item.name).includes(nameKey(clause.property)))
    || (/\bcast/i.test(clause.text) && spellsOf(item).some(spell => slugify(clause.text).includes(spell)));
  const picked = new Map();
  for ( const clause of clauses.filter(entry => entry.kind !== "passive") ) {
    const able = actions.filter(item => fits(clause, item)), own = able.filter(item => named(clause, item));
    const action = (own.length === 1) ? own[0] : ((own.length === 0) && (able.length === 1)) ? able[0] : null;
    if ( action ) picked.set(clause, action);
  }
  for ( const action of new Set(picked.values()) ) {
    const claims = [...picked].filter(([, item]) => item === action).map(([clause]) => clause);
    const own = claims.filter(clause => named(clause, action));
    if ( claims.length > 1 ) for ( const clause of claims ) if ( (own.length !== 1) || (clause !== own[0]) ) picked.delete(clause);
  }
  return picked;
}

/** Whether a clause that casts a spell is told by an Action casting it. */
const castAlready = ({kind, text}, actions) => (kind !== "passive") && /\bcast/i.test(text) && actions.some(item => spellsOf(item).some(spell => slugify(text).includes(spell)));

/** A save or damage dice the item's converted Actions have already: what a clause of the same is told by. */
function alreadyRolled(outcome, items) {
  const definitions = items.flatMap(item => [item.system?.definition, ...(item.system?.ruleElements ?? []).map(rule => rule.data?.action)]).filter(Boolean);
  const rolls = [...(outcome.damage ?? [])].map(part => [part.expression, part.damageType]);
  return definitions.some(own => (outcome.save && same([own.save?.ability, own.save?.dc?.value], [outcome.save.ability, outcome.save.dc.value]))
    || (own.damage ?? []).some(part => rolls.some(roll => same(roll, [part.expression, part.damageType]))));
}

/**
 * Read what an item's text says beyond its converted data and fold it in, `result` being convertItem's (changed in place and
 * returned, with `clauses`: each clause and what became of it, for the census). `document`: its dnd5e source.
 */
export function readItemText(document, result) {
  const {items} = result;
  if ( !PHYSICAL.has(document.type) ) return result;
  let gear = items.find(item => item.type === "gear");
  const actions = items.filter(item => item.type === "action");
  const teller = gear ?? actions.find(item => notesOf(item).some(note => BY_HAND.test(note))) ?? actions.find(item => item.system.definition?.metadata?.spellLevel == null);
  if ( !teller ) return result;
  const img = teller.img, base = slugify(document.name);
  // A template's enchantment gives what its weapon has; that weapon's attacks are not these Items'.
  const template = actions.some(item => item.system.definition.enchant);
  const attacks = template ? [] : actions.filter(item => (item.system.definition.attack?.statistic === "weapon"));
  const clauses = clausesOf(teller.system.description, {covered: coveredBy(items), name: document.name});
  const picked = actionsFor(clauses, items);
  const pools = poolsOf(items), taken = new Set(items.flatMap(item => (item.system.ruleElements ?? []).map(rule => rule.id)));
  const ruled = (rules, suffix) => rules.map(rule => {
    let id = `${base}-${suffix}`;
    for ( let more = 2; taken.has(id); more++ ) id = `${base}-${suffix}-${more}`;
    taken.add(id);
    return {schemaVersion: 1, id, ...rule};
  });
  const valid = definition => validateActionDefinition(definition).ok;
  const context = {name: document.name, img, type: document.type, items, gear, attacks, pools, rules: ruled};

  /** Fold one clause's pieces; whether they could be. Nothing changes when they can't. */
  const fold = (clause, reader, pieces) => {
    const action = picked.get(clause), byHand = Boolean(action && notesOf(action).some(note => BY_HAND.test(note)));
    const {ruleElements=[], attackRules=[], trigger=null, outcome=null} = pieces;
    // What a use costs is its Action's: one not found, or automated already, is left alone.
    if ( (clause.kind === "activated") && (!byHand || !outcome) ) return false;
    if ( outcome && !trigger && (clause.kind !== "activated") ) return false;
    const writes = [];
    if ( ruleElements.length ) {
      if ( !gear && ((document.type !== "weapon") || template || !attacks.length) ) return false;
      const rules = ruled(ruleElements.map(rule => newPart(rule, gear?.system.ruleElements ?? [])).filter(Boolean), reader.id);
      if ( ruleIssues(rules).length ) return false;
      if ( rules.length ) writes.push(() => {
        if ( !gear ) {
          // A weapon that gives its holder something is gear too, as convertItem makes one.
          const {source} = teller.flags.wildpath;
          gear = gearOf(document, {id: stableId(`${document._id}:gear`), img, description: teller.system.description, source, notes: result.notes, grants: items.map(item => item._id)});
          items.unshift(gear);
          context.gear = gear;
        }
        gear.system.ruleElements.push(...rules);
      });
    }
    if ( attackRules.length ) {
      if ( !attacks.length ) return false;
      const rules = attackRules.filter(rule => newPart(rule, attacks.flatMap(item => item.system.ruleElements)));
      if ( ruleIssues(ruled(rules, "check")).length ) return false;
      for ( const attack of (rules.length ? attacks : []) ) writes.push(() => attack.system.ruleElements.push(...ruled(rules, reader.id)));
    }
    if ( outcome && alreadyRolled(outcome, items) ) return false;
    const {ownAttack=false, id: _id, ...event} = trigger ?? {};
    if ( ownAttack && !attacks.length ) return false;
    const tag = `hit:${base}`;
    const data = trigger ? {kind: "reaction", ...event, ...(ownAttack ? {match: {...event.match, tagsAll: [...(event.match?.tagsAll ?? []), tag]}} : {})} : null;
    if ( outcome && byHand ) {
      const {definition} = action.system;
      // Its own data wins: a reader never replaces a roll or an effect it has.
      if ( Object.keys(outcome).some(key => !["range", "targeting", "tags"].includes(key) && (key in definition)) ) return false;
      if ( data && action.system.ruleElements.some(rule => rule.type === "Trigger") ) return false;
      const next = {...definition, ...outcome, tags: [...new Set([...(definition.tags ?? []), ...(outcome.tags ?? [])])], ...(data ? {range: {type: "special"}, targeting: {type: "single", required: true, count: 1}, ...outcome} : {})};
      if ( (outcome.effects ?? []).some(effect => effect.concentration) ) delete next.concentration;
      if ( !valid(next) ) return false;
      writes.push(() => {
        action.system.definition = next;
        if ( data ) action.system.ruleElements.push(...ruled([{type: "Trigger", data}], reader.id));
        const left = [pieces.rest, unlimited(clause, next, pools)].filter(Boolean).map(rest => `text: ${rest.slice(0, 160)} (by hand)`);
        action.flags.wildpath.conversion.notes = [...notesOf(action).filter(note => !BY_HAND.test(note)), ...left];
      });
    } else if ( trigger ) {
      if ( clause.limit || (clause.kind !== "triggered") ) return false;
      const pool = clause.charges ? [...pools].filter(([, own]) => (own.recovery !== "turn")).map(([id]) => id) : [];
      if ( clause.charges && ((pool.length !== 1) || clause.charges.more || clause.charges.max) ) return false;
      const inline = {schemaVersion: 1, id: `action:srd-${base}-${reader.id}`, label: document.name, tags: ["magical"],
        costs: {allOf: [...(clause.cost ? [{capability: clause.cost, amount: 1}] : []), ...(clause.charges ? [{capability: pool[0], amount: clause.charges.value}] : [])]},
        range: {type: "special"}, targeting: {type: "single", required: true, count: 1}, ...outcome};
      const carrier = gear ?? attacks[0];
      if ( !outcome || !carrier || !valid(inline) ) return false;
      const [rule] = ruled([{type: "Trigger", data: {...data, action: inline}}], reader.id);
      inline.id = `action:srd-${rule.id}`;
      if ( ruleIssues([rule]).length ) return false;
      writes.push(() => carrier.system.ruleElements.push(rule));
    }
    for ( const write of writes ) write();
    if ( ownAttack && writes.length ) for ( const attack of attacks ) attack.system.definition.tags = [...new Set([...(attack.system.definition.tags ?? []), tag])];
    return true;
  };

  const before = items.flatMap(notesOf);
  for ( const clause of clauses ) {
    const action = picked.get(clause);
    clause.action = action?.name ?? null;
    if ( action ? !notesOf(action).some(note => BY_HAND.test(note)) : castAlready(clause, actions) ) { clause.state = "automated"; continue; }
    clause.state = "unread";
    // A potion or a piece of ammunition gives nothing by being carried.
    if ( !clause.offered || clause.listed || ((clause.kind === "passive") && !gear && (document.type !== "weapon")) || ((clause.kind === "activated") && !clause.outcome) ) continue;
    for ( const reader of READERS[clause.kind] ) {
      const pieces = reader.read(clause, {...context, action: action ?? null});
      if ( !pieces ) continue;
      if ( fold(clause, reader, pieces) ) Object.assign(clause, {state: pieces.rest ? "partly" : "read", reader: reader.id, pieces});
      break;
    }
  }
  result.clauses = clauses;
  if ( !clauses.some(clause => clause.reader) ) return result;

  // The item's notes follow its Actions'; what its text still says by hand, once something of it was read, is noted once.
  const unread = clauses.filter(clause => clause.state === "unread");
  const after = items.filter(item => item !== gear).flatMap(notesOf);
  const gone = note => BY_HAND.test(note) && before.includes(note) && !after.includes(note);
  const added = [...after.filter(note => note.startsWith("text: ")), ...clauses.filter(clause => clause.pieces?.rest).map(({pieces: {rest}}) => `text: ${rest.slice(0, 160)} (by hand)`),
    ...(unread.length ? [`text: also by hand: ${unread.map(({property, text}) => `${property ? `${property}: ` : ""}${text.slice(0, 80)}`).join(" | ")}`] : [])];
  const renoted = notes => [...new Set([...notes.filter(note => !gone(note)), ...added])];
  result.notes = renoted(result.notes ?? []);
  const holder = gear ?? items[0];
  holder.flags.wildpath.conversion.notes = renoted(notesOf(holder));
  return result;
}

/** What is left by hand of a use's limit when its Action has no pool of it ("until the next dawn"). */
function unlimited({limit}, definition, pools) {
  if ( !limit ) return null;
  const spent = (definition.costs?.allOf ?? []).some(({capability}) => (String(maximumOf(pools.get(capability))) === limit.max) && !ECONOMY.has(capability));
  return spent ? null : `used ${limit.max} time${limit.max === "1" ? "" : "s"} until ${{sr: "a Short Rest", lr: "a Long Rest"}[limit.recovery[0].period] ?? `the next ${limit.recovery[0].period}`}`;
}
