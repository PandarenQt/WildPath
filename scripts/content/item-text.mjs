import {validateActionDefinition} from "../../module/helpers/action-definitions.mjs";
import {realGapNotes} from "../../module/helpers/conversion-notes.mjs";
import {ruleIssues} from "../../module/helpers/rule-builder.mjs";
import {gearOf, SILENT_NOTE, slugify, stableId} from "./dnd5e-to-wildpath.mjs";
import {chargesSpent, limitOf, nameKey, words} from "./saddlebag-to-dnd5e.mjs";
import {ACTIVATED_READERS} from "./item-text/activated.mjs";
import {activationOf, diceOf, isItself, plain, sentencesOf, W} from "./item-text/parse.mjs";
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
const MECHANICAL = new RegExp(String.raw`\d|\b(?:you (?:can|may|must|have|gain|are|take|know|don't|lose|also|become|regain|ignore|count)|can't|cannot|must|only|until|while|unless|instead|if|when(?:ever)?|dis?advantage|advantage|resistance|immun\w+|vulnerab\w+|saving|save|check|action|reaction|charges?|feet|damage|hit points?|spells?|cast|speed|bonus|proficien\w+|creatures?|target|light|teleport\w*|turn|round|minute|hour|day|dawn|dusk|rest|summon\w*|destroyed|unaffected|automatically|ends|follows|effect|property|properties|benefits?|${W.CONDITION})\b`, "i");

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
/** Taking the thing itself in, its use though no cost is said: "When you drink this potion (using an action), you ...". */
const TAKEN_IN = new RegExp(`^(?:when|once|after|if) you (?:use an action to )?(?:drink|eat|consume|swallow|ingest|imbibe) ${W.THING}(?: (?:as|using) an action)?, (?=you )`, "i");
/** A use that is one of the options after it, and nothing else ("use one of the following properties:"), as an outcome's words. */
const ONE_OF = /^(?:(?:use|activate|choose|create|invoke|produce|gain|speak) )?(?:any )?one of (?:(?:its|the|their) )?following(?: [\w-]+){0,2} (?:properties|abilities|effects|options|powers|benefits|features|functions|modes|commands|command words)(?: of your choice)?[.:]$/i;
/** One that does something first: its options are found, but not offered, as what they say is not all of it. */
const THEN_ONE_OF = /(?:^|[.] )(?:When you do, )?(?:you can )?choose one of the following (?:properties|effects|options)[.:]$/i;
/** A choice between properties that costs nothing itself. */
const EACH = new RegExp(`^(?:${WORN}, )?you can (?:expend [^.,]{1,50}?charges? to )?use (?:any )?one of (?:its |the )?following properties[.:]$`, "i");
/** What a named property may hold only in: a form, a state or a choice its item's text speaks of. */
const STATES = /\b(?:forms?|modes?|shapes?|states?|phases?|stages?|settings?|stances?|transform\w*|depend\w*|determine[ds]?|random\w*|chosen|choose|choice|either|active|activated|activate|dormant|awakened|currently|varies|variants?|types? of|each (?:of|gem|side|face|color|season)|rarity|(?:table|chart) below|becomes?|turns? into|changes?|set (?:of|bonus)|pieces?|both|the following)\b/i;
const VARIANT = /^(?:common|uncommon|rare|very rare|legendary|artifact|minor|major|greater|lesser|superior|perfect|normal)\b|\b(?:form|mode|shape|state|stance|bonus)$|\d/i;
const RARITY = /^(?:very )?(?:common|uncommon|rare|legendary)$|\((?:very )?(?:common|uncommon|rare|legendary)\)/i;
const LIMIT_SENTENCE = /^(?:Once\b|After\b|This (?:property|ability|effect)|The [\w' ]{1,40}? can't|You can(?:'t| use this)|It can't|A \w+ can't)/;

/** An item's text by its properties, in order: `[{property, list, lines: [{text, list}]}]` (`list`: a list's entry of its own); its type line and its flavour text left out. */
function propertiesOf(html) {
  const lines = String(html ?? "").replace(/<table\b.*?<\/table>/gis, "\n• (table)\n").replace(/<li\b[^>]*>/gi, "\n• ").replace(/<h\d[^>]*>(.*?)<\/h\d>/gis, "\n<strong>$1</strong>\n")
    .replace(/<\/?(?:p|div|section|ul|ol|br|hr|article|blockquote)\b[^>]*>|<\/li>/gi, "\n").split("\n");
  const properties = [{property: "", list: false, lines: []}];
  for ( const line of lines ) {
    const list = line.startsWith("• "), own = list ? line.slice(2) : line;
    const [all, open, name] = /^\s*((?:<(?:strong|em|b|i)>\s*)+)([^<]{1,70}?)\s*(?:<\/(?:strong|em|b|i)>\s*)+[.:]?/i.exec(own) ?? [];
    const headed = all && /strong|<b>/i.test(open) && (/[.:]\s*$/.test(name) || /[.:]$/.test(all.trim()) || !plain(own.slice(all.length)));
    if ( headed && /^flavou?r\b/i.test(plain(name)) ) break;
    if ( headed ) properties.push({property: plain(name).replace(/[.:]+$/, ""), list, lines: []});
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

/** What a sentence's use costs (activationOf): not one it only follows ("after you use an action to ...") another creature's, nor one that only gives a limit back. */
function useOf(sentence) {
  if ( /^(?:an?|another|any|each|the|that) (?:[\w-]+ ){0,3}?(?:creature|target|humanoid)\b|^Once (?:this|the|it|you)\b[^,]{0,60}\bused\b/i.test(sentence) ) return null;
  const used = activationOf(sentence), end = used ? used.index + used.text.length : 0;
  if ( !used || !/\b(?:after|whenever|each time) you $/i.test(sentence.slice(0, used.index)) ) return used;
  const next = activationOf(sentence.slice(end));
  return next ? {...next, index: next.index + end} : null;
}

/**
 * An item's text as clauses: `[{property, kind, text, offered, ...}]`, `kind` "passive" | "triggered" | "activated".
 * - passive: one part of a sentence, "you" its subject, the wearing left out ("you have resistance to cold damage").
 * - triggered: what happens and what follows (`said`: without the wearing), with `cost` (its "reaction" or "bonus-action") and `charges` when its words say so.
 * - activated: a use, with `cost`, `charges`, `limit` and `outcome`, its words after them; no `outcome` when they can't be told apart,
 *   and no `cost` when none is said (`uncosted`: "When you drink this potion, you ...").
 *   `scaled`: {min, max, per} when the charges are chosen, `max` null for as many as it has, `per` its words "for each charge you expend",
 *   `all` when it must spend all it has: never folded, as no choice of charges says that.
 *   `listed`: {intro, option} for one option of "use one of the following properties:", with what the intro costs.
 * `joined`: its text took in a list no one can read apart, so it is not offered.
 * `covered`: whether a sentence is told by the item's converted data already. `name`: the item's.
 */
export function clausesOf(html, {covered=() => false, name=""}={}) {
  const clauses = [];
  const chosen = /\bchoose one of the following\b|\bdepends? on (?:where|which|how)\b/i.test(plain(html));
  const properties = propertiesOf(html);
  // A name is only a title when nothing else of the text speaks of it, or of a form or a choice it could be.
  const titled = entry => {
    const others = properties.filter(other => other !== entry).map(other => `${other.property}. ${other.lines.map(line => line.text).join(" ")}`).join(" ");
    return !VARIANT.test(entry.property) && !RARITY.test(entry.property) && !entry.list && !STATES.test(`${others} ${entry.lines.map(line => line.text).join(" ")}`)
      && !others.toLowerCase().includes(entry.property.toLowerCase());
  };
  let choosing = null, each = false;
  for ( const entry of properties ) {
    const {property, lines} = entry;
    // Properties used one at a time, each saying its own cost, are each a use of their own ("to use one of the following properties:").
    const offered = !NOT_OFFERED.test(property) && (!(chosen && property) || each);
    const said = lines.map(line => line.text).join(" ");
    if ( choosing && property && !NOT_OFFERED.test(property) && said && !activationOf(said) ) {
      clauses.push(optionOf(choosing, property, said));
      continue;
    }
    choosing = null;
    const title = property && titled(entry);
    // "You gain the following benefits:" and no other condition: what its lines give is had as simply as if each said so.
    let benefits = false, headed = false;
    let current = null;
    const start = (kind, text, data={}) => {
      // Under a property's name its holder may have it only in a form or a state named elsewhere, unless it says it is worn.
      const worn = !property || title || benefits || new RegExp(WORN, "i").test(text);
      current = {property, kind, text, offered: offered && ((kind !== "passive") || (worn && !(each && property))), ...data}; clauses.push(current);
    };
    for ( const {text: line, list} of lines ) {
      const from = clauses.length;
      if ( benefits && !list && !/^You (?:have|gain|are|can)\b|^Your\b/.test(line) ) benefits = false;
      for ( const sentence of sentencesOf(line).flatMap(unjoined) ) {
        if ( new RegExp(`^(?:${WORN}, )?you (?:gain|have) the following (?:benefits|properties|effects|traits):$`, "i").test(sentence) && (!property || new RegExp(WORN, "i").test(sentence))
          && (!WORN_ANY.test(sentence) || isItself(WORN_ANY.exec(sentence)[0], name)) ) { benefits = true; current = null; continue; }
        const follows = list || headed;
        if ( /:$/.test(sentence) ) headed = true;
        if ( follows && current && !benefits ) { current.text += ` ${sentence}`; current.joined = true; continue; }
        if ( covered(sentence) || (!MECHANICAL.test(sentence) && !(current && CONTINUES.test(sentence) && DENIES.test(sentence))) ) continue;
        const limit = LIMIT_SENTENCE.test(sentence) ? limitOf(sentence) : null;
        if ( limit && current && (current.kind !== "passive") && !current.limit ) { current.limit = limit; continue; }
        if ( TAKEN_IN.test(sentence) ) { start("activated", sentence, {uncosted: true}); continue; }
        const used = useOf(sentence);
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
        if ( used && !(inUse && CONTINUES.test(sentence)) ) start((happens || /\bwhen(?:ever)? (?:you|a|an|another)\b/i.test(sentence.slice(0, used.index)) || (used.cost === "reaction")) ? "triggered" : "activated", sentence, {cost: used.cost, ...(chargesSpent(sentence) ? {charges: chargesSpent(sentence)} : {})});
        else if ( happens && !bound && (!inUse || apart || /^When(?:ever)? you (?:hit|roll)\b/i.test(sentence)) ) start("triggered", sentence, chargesSpent(sentence) ? {charges: chargesSpent(sentence)} : {});
        else if ( current && (bound || (inUse && !apart) || CONTINUES.test(sentence)) ) current.text += ` ${sentence}`;
        else start("passive", sentence);
      }
    }
    if ( (current?.kind === "activated") && !current.joined && (ONE_OF.test(withOutcome(current, name).outcome ?? "") || THEN_ONE_OF.test(current.text)) ) {
      choosing = current;
      current.offered = false;
    }
    if ( current?.kind === "passive" && EACH.test(current.text) ) each = true;
  }
  return clauses.flatMap(clause => ((clause.kind === "passive") ? partsOf(clause, name) : [clause.listed ? clause : (clause.kind === "activated") ? withOutcome(clause, name)
    : {...clause, said: unworn(clause.text, name, WORN_FIRST, WORN_INSIDE), ...scaledOf(clause)}]));
}

/** One option of a use that is a choice between several, as a use of its own: what the choice costs, or the charges it names itself. */
function optionOf({kind, cost, charges, limit, text: intro}, property, said) {
  const bare = !THEN_ONE_OF.test(intro);
  const own = /\((\d+) charges?\)/i.exec(`${property} ${said}`);
  const spent = own ? {value: Number(own[1])} : charges;
  const text = said.replace(/^\(?\d+ charges?\)?[.:]? /i, "");
  // One that says no charges of its own where they vary is not known to cost any.
  return {property: property.replace(/ ?\(\d+ charges?\)/i, ""), kind, text, offered: bare && Boolean(own || !(charges?.more || charges?.max)), cost,
    ...(spent ? {charges: spent} : {}), ...(limit ? {limit} : {}), outcome: text.replace(/^You (?:can )?(?=\w)/, ""), listed: {intro, option: property}};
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
const PER = /\b(?:for each|per)(?: \w+)? charge(?: (?:you )?(?:spend|spent|expend|expended|use|used))?(?: (?:above|beyond|after) the first)?\b/i;
const EVERY_CHARGE = /\bexpend(?:s|ing)? (?:all|every)\b[^.,]{0,40}? charges?\b/i;
/** `scaled` for charges that are chosen, with what its words say of each; `all` when it takes every one, which is no choice. */
const scaledOf = ({charges, text}) => ((charges?.more || charges?.max) ? {scaled: {min: charges.value, max: charges.max ?? null, per: PER.exec(text)?.[0] ?? null, ...(EVERY_CHARGE.test(text) ? {all: true} : {})}} : {});
/** An activated clause with its `outcome`: the words after its cost, its charges and its command word, and `scaled` for charges that are chosen. */
function withOutcome(clause, name) {
  const lead = (clause.uncosted ? TAKEN_IN : USED).exec(clause.text)?.[0], worn = WORN_ANY.exec(lead ?? "")?.[0];
  if ( !lead || (worn && !isItself(worn, name)) ) return clause;
  const [first, ...more] = sentencesOf(clause.text.slice(lead.length));
  const outcome = [unworn(first, name, new RegExp(` ${WORN}(?=\\.$)`, "i")), ...more].join(" ").replace(clause.uncosted ? /^you / : /^$/, "");
  return {...clause, outcome, ...scaledOf(clause)};
}

/* -------------------------------------------- */

/** A text's own notes to its GM (dnd5e's "Foundry Note"): about its data, never its rules. */
const GM_NOTES = /<section\b[^>]*\bclass="secret[^>]*>.*?<\/section>/gis;
const notesOf = item => item.flags?.wildpath?.conversion?.notes ?? [];
const poolsOf = items => new Map(items.flatMap(item => item.system?.ruleElements ?? []).filter(rule => rule.type === "GrantResource").map(rule => [rule.data.resourceId, rule.data]));
/** The spells an Action casts, by its tags. */
const spellsOf = item => (item.system.definition?.tags ?? []).filter(tag => tag.startsWith("spell:")).map(tag => tag.slice(6));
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

/** An Action its publisher made to note a roll's result or a last charge spent, by its name. */
const RESULT = /^(?:you )?rolled \S|^(?:get|got) a \d+\b|\blast charge$/i;
/** A use that only undoes one before it: only what no other use fits is taken for one. */
const ENDS = /^(?:end|dismiss|remove|extinguish|douse|snuff|stop|revert|deactivate|cancel|retract|doff|undo|transform (?:it|them) back)\b/i;
/** Words an Action's name says nothing with. */
const SAYS_NOTHING = new Set("the and for with from its this that you your use using utility activity effect effects show chat cast activate action bonus reaction speak command word item expend charge charges common uncommon rare very legendary".split(" "));
const stemsOf = (text, endings="ing|ed|es|s|e") => new Set((words(text).toLowerCase().replace(/'s\b/g, "").match(/[a-z]{3,}/g) ?? []).filter(word => !SAYS_NOTHING.has(word)).map(word => word.replace(new RegExp(`(?<=\\w{3})(?:${endings})$`), "")));
/** What an Action's name says beyond its item's: "Test Rod (Blink 2)" is "Blink", "Test Rod (Test Rod)" nothing. */
function qualifierOf(name, base) {
  const plainBase = base.replace(/ \([^)]*\)$/, "");
  const own = [base, plainBase].filter(entry => name.startsWith(entry)).map(entry => name.slice(entry.length))[0] ?? name;
  const last = / (\((?:[^()]|\([^)]*\))+\))$/.exec(own)?.[1] ?? (own === name ? "" : own);
  const said = last.trim().replace(/^\((.*)\)$/, "$1").replace(/^: /, "").replace(/ ?\((?:charge )?track(?:ing)?\b[^)]*\)/i, "").replace(/(?: -)? utility$/i, "").replace(/ \d+$/, "").trim();
  return [base, plainBase].some(entry => nameKey(entry) === nameKey(said)) || !stemsOf(said).size ? "" : said;
}

/**
 * Each activated or triggered clause's Action. Pairs are settled from the surest evidence down (its property's name, the spell
 * it casts, the words of the Action's name, then only its cost), each only where neither could be another's.
 */
function actionsFor(clauses, items, base) {
  const pools = poolsOf(items), all = items.filter(item => item.type === "action"), byHand = item => notesOf(item).some(note => BY_HAND.test(note));
  const about = new Map(all.map(item => [item, qualifierOf(item.name, base)]));
  // A potion's own uses, not a wand's charges: spending one is using it.
  const counted = items.some(item => item.flags?.wildpath?.source?.type === "consumable") && !items.some(item => /\bcharges?\b/i.test(item.system.description) && !spellsOf(item).length);
  const costsOf = ({system: {definition}}) => {
    const costs = definition.costs?.allOf ?? [];
    return {turn: costs.filter(cost => ECONOMY.has(cost.capability)).map(cost => cost.capability), spent: costs.filter(cost => !ECONOMY.has(cost.capability))};
  };
  // Its cost and its charges, as its words say them.
  const fits = (clause, item) => {
    const {turn, spent} = costsOf(item);
    if ( (!same(turn, clause.cost ? [clause.cost] : []) && !(clause.uncosted && same(turn, ["action"]))) || (spent.length > 1) ) return false;
    if ( clause.charges ) return spent[0]?.amount === clause.charges.value;
    const maximum = maximumOf(pools.get(spent[0]?.capability));
    return !spent.length || (maximum === 1) || (counted && (spent[0].amount === 1)) || Boolean(clause.limit && (spent[0].amount === 1) && (String(maximum) === clause.limit.max));
  };
  // Or one its publisher left a cost or the charges out of ("active", "special"); never another cost.
  const nearly = (clause, item) => {
    const {turn, spent} = costsOf(item);
    return fits(clause, item) || (byHand(item) && (!turn.length || fits({...clause, charges: undefined, limit: undefined}, {system: {definition: {costs: {allOf: turn.map(capability => ({capability, amount: 1}))}}}}))
      && (!spent.length || fits({...clause, cost: undefined, uncosted: false}, {system: {definition: {costs: {allOf: spent}}}})));
  };
  const named = (clause, item) => Boolean(clause.property) && (nameKey(about.get(item)) === nameKey(clause.property));
  const partly = (clause, item) => (nameKey(clause.property).length > 3) && nameKey(about.get(item)).includes(nameKey(clause.property));
  const casts = (clause, item) => { const [use] = sentencesOf(clause.text); return CASTS.test(use) && spellsOf(item).some(spell => slugify(use).includes(spell)); };
  const swings = item => (item.system.definition.attack?.statistic === "weapon");
  const stems = new Map(clauses.map(clause => [clause, stemsOf(`${clause.property} ${useOnly(clause.text)}`)]));
  const acts = new Map(clauses.map(clause => [clause, stemsOf(`${clause.property} ${useOnly(clause.text)}`, "ing|es|s|e")]));
  // Its first sentence's words, "attached" not taken for "attach".
  const verbs = new Map(clauses.map(clause => [clause, stemsOf(`${clause.property} ${sentencesOf(clause.text)[0].replace(/\b(?:until|unless)\b.*/i, "")}`, "ing|es|s|e")]));
  const verbOf = item => [...stemsOf(about.get(item), "ing|es|s|e")][0];
  // One named for ending something takes only a use that does.
  const ends = (clause, item) => !ENDS.test(about.get(item)) || verbs.get(clause).has(verbOf(item));
  // Every word of its name, the first of them not only as what was done before ("Attach a Key" is not "the attached keys").
  const says = (clause, item) => {
    const own = [...stemsOf(about.get(item))];
    return own.length > 0 && !swings(item) && own.every(stem => stems.get(clause).has(stem)) && acts.get(clause).has(verbOf(item)) && ends(clause, item);
  };
  // All its name says beyond the item's own words, or what it does first; or its name is only words spoken ("Not Today!").
  const common = stemsOf(base, "ing|es|s|e");
  const alike = (clause, item) => {
    const telling = [...stemsOf(about.get(item), "ing|es|s|e")].filter(stem => !common.has(stem));
    const told = telling.length > 0 && (telling.every(stem => acts.get(clause).has(stem)) || (telling.includes(verbOf(item)) && verbs.get(clause).has(verbOf(item))));
    return (told && ends(clause, item)) || (/["“!]/.test(about.get(item)) && Boolean(clause.charges || (clause.cost === "reaction")));
  };
  // By its cost alone: never a weapon's attack, a spell's cast or a free one its data tells whole (extra damage), nor one whose
  // name says something the clause does not, nor a use only its item of one rarity has.
  const could = (clause, item) => !clause.listed && !(/command word/i.test(item.name) && !/command (?:word|phrase)/i.test(clause.text)) && !spellsOf(item).length && !swings(item)
    && !RARITY.test(clause.property) && (byHand(item) ? (!about.get(item) || alike(clause, item))
      : ((item.system.definition.costs?.allOf ?? []).length > 0));
  // One that may be another's all the same: it casts a spell some Action casts, or only a converted Action of another name costs as much.
  const doubtful = (clause, item) => actions.some(other => casts(clause, other)) || (!byHand(item) && Boolean(about.get(item)) && !alike(clause, item));
  // What notes a roll's result or the last charge is no use its text could describe as one.
  const actions = all.filter(item => !(byHand(item) && RESULT.test(about.get(item))));
  const picked = new Map(), used = clauses.filter(clause => clause.kind !== "passive");
  const settle = (able, refused=() => false) => {
    const left = used.filter(clause => !picked.has(clause)), free = actions.filter(item => ![...picked.values()].includes(item));
    const pairs = left.flatMap(clause => free.filter(item => able(clause, item)).map(item => [clause, item]));
    for ( const [clause, item] of pairs ) if ( pairs.filter(pair => (pair[0] === clause) || (pair[1] === item)).length === 1 && !refused(clause, item) ) picked.set(clause, item);
  };
  // Named, its charges may also be ones its words leave to its item's.
  const turned = (clause, item) => nearly(clause, item) || (!clause.charges && byHand(item) && nearly(clause, {...item, system: {definition: {costs: {allOf: costsOf(item).turn.map(capability => ({capability, amount: 1}))}}}}));
  for ( const told of [named, partly, casts, says] ) for ( const cost of [fits, nearly, turned] ) settle((clause, item) => told(clause, item) && cost(clause, item));
  settle((clause, item) => could(clause, item) && fits(clause, item) && !ENDS.test(clause.outcome ?? ""), doubtful);
  settle((clause, item) => could(clause, item) && fits(clause, item), doubtful);
  // Several of one name and cost are numbered in their text's order ("Test Rod", "Test Rod 2"), as every series told apart above is.
  const numbered = item => { const [, name, number="1"] = /^(.*?)(?: (\d+))?\)?$/.exec(item.name); return [name, Number(number)]; };
  for ( const first of actions.filter(byHand) ) {
    const taken = new Set(picked.values()), like = actions.filter(item => numbered(item)[0] === numbered(first)[0]);
    const group = like.filter(item => byHand(item) && !taken.has(item) && same(Object.values(costsOf(item)).map(costs => costs.map(cost => cost.amount ?? cost)), Object.values(costsOf(first)).map(costs => costs.map(cost => cost.amount ?? cost))))
      .sort((a, b) => numbered(a)[1] - numbered(b)[1]);
    const left = used.filter(clause => !picked.has(clause) && group.some(item => could(clause, item) && fits(clause, item)));
    if ( (group.length < 2) || (left.length !== group.length) || left.some((clause, index) => doubtful(clause, group[index])) || (new Set(group.map(item => numbered(item)[1])).size !== group.length) || taken.has(first) ) continue;
    if ( actions.some(item => !group.includes(item) && !taken.has(item) && left.some(clause => could(clause, item) && fits(clause, item))) ) continue;
    const pairs = [...left.map((clause, index) => [clause, group[index]]), ...[...picked].filter(([, item]) => like.includes(item))].sort((a, b) => used.indexOf(a[0]) - used.indexOf(b[0]));
    if ( pairs.some(([, item], index) => index && (numbered(item)[1] <= numbered(pairs[index - 1][1])[1])) || !left.every((clause, index) => could(clause, group[index]) && fits(clause, group[index])) ) continue;
    left.forEach((clause, index) => picked.set(clause, group[index]));
  }
  // The item's only by-hand Action and its only use.
  const hands = actions.filter(byHand), uses = used.filter(clause => !clause.listed && !NOT_OFFERED.test(clause.property) && !castAlready(clause, actions));
  if ( (hands.length === 1) && (uses.length === 1) ) settle((clause, item) => (clause === uses[0]) && could(clause, item) && ((item === hands[0]) ? nearly(clause, item) : fits(clause, item)), doubtful);
  return picked;
}

/** A clause's use alone: the sentence it opens with and those that go on from it. What else was taken in with it is no evidence of which use it is. */
function useOnly(text) {
  const [use, ...more] = sentencesOf(text), end = more.findIndex(sentence => !CONTINUES.test(sentence) && !/^(?:When(?:ever)? (?:it|they) do(?:es)?|Your?) /.test(sentence));
  return [use, ...more.slice(0, (end < 0) ? more.length : end)].join(" ");
}

/** Words that cast a spell, not of one cast before ("a spell cast in this way"). */
const CASTS = /\b(?:to|can|may|must|and|or|then|you)(?: \w+ly| also| instead)? cast\b|\bcasting\b/i;
/** Whether a clause that casts a spell is told by an Action casting it. */
function castAlready({kind, text}, actions) {
  const use = useOnly(text);
  return (kind !== "passive") && CASTS.test(use) && actions.some(item => spellsOf(item).some(spell => slugify(use).includes(spell)));
}

/** A save or damage dice the item's converted Actions have already: what a clause of the same is told by. */
function alreadyRolled(outcome, items) {
  const definitions = items.flatMap(item => [item.system?.definition, ...(item.system?.ruleElements ?? []).map(rule => rule.data?.action)]).filter(Boolean);
  const rolls = [...(outcome.damage ?? [])].map(part => [part.expression, part.damageType]);
  return definitions.some(own => (outcome.save && same([own.save?.ability, own.save?.dc?.value], [outcome.save.ability, outcome.save.dc.value]))
    || (own.damage ?? []).some(part => rolls.some(roll => same(roll, [part.expression, part.damageType]))));
}

/** The converted Actions giving by hand an effect rule (a slowed Speed) that `outcome` now gives by itself: both would add up. */
function givenByHand(outcome, actions) {
  const rulesOf = definition => (definition.effects ?? []).flatMap(effect => effect.ruleElements ?? []);
  const own = rulesOf(outcome);
  return actions.filter(item => rulesOf(item.system.definition).some(rule => own.some(made => (made.type === rule.type) && same(made.data, rule.data))));
}

/**
 * Read what an item's text says beyond its converted data and fold it in, `result` being convertItem's (changed in place and
 * returned, with `clauses`: each clause and what became of it, for the census). `document`: its dnd5e source. `passive`:
 * only what its holder has always, for an SRD item, whose uses its converter reads; what stays unread is then noted only
 * where nothing else of the item converted (SILENT_NOTE), as its converter may have read the rest its own way.
 */
export function readItemText(document, result, {passive=false}={}) {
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
  const clauses = clausesOf(teller.system.description.replace(GM_NOTES, ""), {covered: coveredBy(items), name: document.name});
  const picked = actionsFor(clauses, items, document.name);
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
    const {ruleElements=[], attackRules=[], trigger=null, outcome=null, scale=null} = pieces;
    // What a use costs is its Action's: one not found, or automated already, is left alone.
    if ( (clause.kind === "activated") && (!byHand || !outcome) ) return false;
    // Charges its words spend in a way that can't be counted ("any 2 charges") are not known to be its Action's.
    if ( action && !clause.charges && /\b(?:expend|spend)\w*\b[^.]*\bcharges?\b/i.test(clause.text) ) return false;
    // Charges that are chosen are read only by a reader that says what each does.
    if ( (Boolean(clause.scaled) !== Boolean(scale)) || clause.scaled?.all ) return false;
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
      const definition = scale ? scaledBy(scale, clause, outcome, costed(clause, action.system.definition, pools), action.name) : costed(clause, action.system.definition, pools);
      if ( !definition ) return false;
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
        action.flags.wildpath.conversion.notes = [...notesOf(action).filter(note => !BY_HAND.test(note) && !(clause.cost && /^activation: .* is not an action-economy cost$/.test(note))), ...left];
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
      writes.push(() => {
        carrier.system.ruleElements.push(rule);
        for ( const twin of givenByHand(outcome, actions) ) twin.flags.wildpath.conversion.notes = [...notesOf(twin), `text: ${twin.name}: its effect is automatic now, not to be used as well`];
      });
    }
    for ( const write of writes ) write();
    if ( ownAttack && writes.length ) for ( const attack of attacks ) attack.system.definition.tags = [...new Set([...(attack.system.definition.tags ?? []), tag])];
    return true;
  };

  const before = items.flatMap(notesOf), silent = before.includes(SILENT_NOTE);
  for ( const clause of clauses ) {
    const action = picked.get(clause);
    Object.assign(clause, {action: action?.name ?? null, actionId: action?._id ?? null});
    if ( action ? !notesOf(action).some(note => BY_HAND.test(note)) : castAlready(clause, actions) ) { clause.state = "automated"; continue; }
    clause.state = "unread";
    // A potion or a piece of ammunition gives nothing by being carried.
    if ( !clause.offered || clause.joined || ((clause.kind === "passive") && !gear && (document.type !== "weapon")) || ((clause.kind === "activated") && !clause.outcome) ) continue;
    if ( passive && (clause.kind !== "passive") ) continue;
    for ( const reader of READERS[clause.kind] ) {
      const pieces = reader.read(clause, {...context, action: action ?? null});
      if ( !pieces ) continue;
      if ( fold(clause, reader, pieces) ) Object.assign(clause, {state: pieces.rest ? "partly" : "read", reader: reader.id, pieces});
      break;
    }
  }
  result.clauses = clauses;
  if ( passive && !silent ) return result;
  let kept = false;
  for ( const action of actions ) {
    if ( spellsOf(action).length || [...picked.values()].includes(action) || !notesOf(action).some(note => BY_HAND.test(note)) ) continue;
    const why = bookkeeping(action, qualifierOf(action.name, document.name), clauses, items);
    if ( !why ) continue;
    action.flags.wildpath.conversion.notes = [`bookkeeping: ${why}`, ...notesOf(action).filter(note => !BY_HAND.test(note))];
    kept = true;
  }
  if ( !kept && !clauses.some(clause => clause.reader) ) return result;

  // The item's notes follow its Actions'; what its text still says by hand, once something of it was read, is noted once.
  const unread = clauses.filter(clause => clause.state === "unread");
  const after = items.filter(item => item !== gear).flatMap(notesOf);
  const gone = note => (note === SILENT_NOTE) || (BY_HAND.test(note) && before.includes(note) && !after.includes(note));
  const added = [...after.filter(note => note.startsWith("text: ")), ...clauses.filter(clause => clause.pieces?.rest).map(({pieces: {rest}}) => `text: ${rest.slice(0, 160)} (by hand)`),
    ...(unread.length ? [`text: also by hand: ${unread.map(({property, text}) => `${property ? `${property}: ` : ""}${text.slice(0, 80)}`).join(" | ")}`] : [])];
  const renoted = (notes, own=[]) => [...new Set([...notes.filter(note => !gone(note)), ...own, ...added])];
  // Bookkeeping is true of its own Action alone: never of another that holds the item's notes for want of gear.
  const bookkept = after.filter(note => /^bookkeeping: /.test(note));
  result.notes = renoted(result.notes ?? [], bookkept);
  const holder = gear ?? items[0];
  holder.flags.wildpath.conversion.notes = renoted(notesOf(holder), gear ? bookkept : []);
  return result;
}

/** An Action's definition with the cost its words give where its publisher gave none ("active"); null when its charges are no one pool's. */
function costed({cost, charges}, definition, pools) {
  const costs = definition.costs?.allOf ?? [], added = [];
  if ( cost && !costs.some(({capability}) => ECONOMY.has(capability)) ) added.push({capability: cost, amount: 1});
  if ( charges && !costs.some(({capability}) => !ECONOMY.has(capability)) ) {
    const held = [...pools].filter(([, pool]) => pool.recovery !== "turn");
    if ( held.length !== 1 ) return null;
    added.push({capability: held[0][0], amount: charges.value});
  }
  return added.length ? {...definition, costs: {...definition.costs, allOf: [...costs, ...added]}} : definition;
}

/**
 * A definition whose charges are chosen when used (`spendAmount`, action-configuration.md): `scale` {componentIds, collection,
 * faces | per} makes those components that many dice, or `per` times as much, for each charge. Null when what `outcome` rolls at the least
 * charges is not that, as nothing else could then be right for more.
 */
function scaledBy({componentIds, collection="damage", faces=null, per=1}, {scaled}, outcome, definition, label) {
  const spent = (definition?.costs?.allOf ?? []).filter(({capability}) => !ECONOMY.has(capability));
  const least = faces ? {type: "dice", number: scaled.min * per, faces} : {type: "constant", value: scaled.min * per};
  const parts = componentIds.map(id => outcome[collection]?.find(part => part.id === id));
  if ( (spent.length !== 1) || definition.configuration?.length || !parts.length || !parts.every(part => same(part?.expression, least)) ) return null;
  return {...definition, costs: {...definition.costs, allOf: definition.costs.allOf.filter(cost => cost !== spent[0])},
    configuration: [{id: "spent", type: "number", label, required: true, min: scaled.min, ...(scaled.max ? {max: scaled.max} : {}),
      effects: [{type: "spendAmount", resourceId: spent[0].capability, componentIds, collection, ...(per === 1 ? {} : {per}), ...(faces ? {faces} : {})}]}]};
}

/** Words of anything done rather than had: a text with none of them names no use. */
const USES = /\b(?:(?:re)?actions?|activat\w*|command|charges?|expend\w*|spend\w*|uses?|using|used|minutes?|choos\w+|choice|rolls? an?|drink\w*|eat\w*|cast\w*|summon\w*|throw\w*|once|dawn|touch\w*|transform\w*)\b/i;
/**
 * Why a by-hand Action needs no automation, or null: only its publisher's way to show its text or to note what is done
 * already. `clauses`: its item's, none of them its own.
 */
function bookkeeping(action, about, clauses, items) {
  const {costs, range: _range, targeting, tags: _tags, label: _label, id: _id, schemaVersion: _version, metadata: _metadata, restores, ...does} = action.system.definition;
  const spends = (costs?.allOf ?? []).some(cost => !ECONOMY.has(cost.capability));
  // What its conversion says it left out is something it does.
  if ( realGapNotes(notesOf(action).filter(note => !BY_HAND.test(note))).length ) return null;
  if ( spends || targeting?.type === "area" || Object.values(does).some(value => (Array.isArray(value) ? value.length : value)) ) return null;
  if ( restores?.length ) return /^(?:you )?rolled an? \d+$|^(?:regain|gain|recover) (?:an?|\d+) charges?$/i.test(about) ? "it gives back charges, which is all it does" : null;
  if ( /\bshow in chat$/i.test(action.name.replace(/\)+$/, "")) ) return "it only shows its item's text in chat";
  if ( /\blast charge$/i.test(about) ) return items.some(item => (item.system?.ruleElements ?? []).some(rule => String(rule.id).endsWith("-last-charge"))) ? "its item rolls for its last charge itself" : null;
  return (!about && !clauses.some(clause => clause.kind !== "passive") && !USES.test(plain(action.system.description))) ? "its item's text names no use" : null;
}

/** What is left by hand of a use's limit when its Action has no pool of it ("until the next dawn"). */
function unlimited({limit}, definition, pools) {
  if ( !limit ) return null;
  const spent = (definition.costs?.allOf ?? []).some(({capability}) => (String(maximumOf(pools.get(capability))) === limit.max) && !ECONOMY.has(capability));
  return spent ? null : `used ${limit.max} time${limit.max === "1" ? "" : "s"} until ${{sr: "a Short Rest", lr: "a Long Rest"}[limit.recovery[0].period] ?? `the next ${limit.recovery[0].period}`}`;
}
