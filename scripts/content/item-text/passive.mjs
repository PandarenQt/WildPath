import {conditionsOf, creatureTypesOf, damageTypesOf, abilityOf, diceOf, isItself, sentencesOf, skillOf, W} from "./parse.mjs";
import {slugify} from "../dnd5e-to-wildpath.mjs";
import {LANGUAGES} from "../../../module/helpers/level-up.mjs";

/**
 * Passive readers: one thing its holder has, always, while it is worn or held. The clause is one part of a sentence with
 * its subject written back ("you have resistance to cold damage"), the wearing left out; any other condition or limit
 * stays in the text, so a pattern matching the whole clause (`^...$`) reads nothing it doesn't account for.
 * `several`, the last, reads a clause of more than one part, or in a situation the engine knows, with the others.
 * `activated.mjs` reads what a use gives for a while with these same readers.
 */

const HAVE = String.raw`you (?:also )?(?:have|gain|are)`;
const whole = (source, clause) => new RegExp(`^${source}$`, "i").exec(clause.text);
const rule = (type, data, predicate=null) => ({type, ...(predicate ? {predicate} : {}), data});
const rules = (...ruleElements) => ({ruleElements});
const modifier = (domains, value) => rule("Modifier", {domains, modifierType: "untyped", value});
/** Creature types as a predicate on an attack's fact ("attack.targetType"), null when one is none. */
function typesAt(path, text) {
  const values = creatureTypesOf(text.replace(/ (?:creatures?|targets?)$/i, ""));
  return values && ((values.length > 1) ? {oneOf: {path, values}} : {equals: {path, value: values[0]}});
}
const TYPES = `${W.CREATURE}(?:(?:, (?:and |or )?| and | or )(?:an? )?${W.CREATURE})*(?: creatures?| targets?)?`;

/** "you have resistance to cold and fire damage", "you are immune to poison damage", "you can't be charmed", "immunity to being frightened". */
const defenses = {
  id: "defenses",
  read(clause) {
    const damage = whole(`${HAVE} (resistance|resistant|immunity|immune|vulnerability|vulnerable) to (${W.DAMAGES}) damage`, clause);
    const types = damage && damageTypesOf(damage[2]);
    // "from attacks made with Ranged weapons", "from the Magic Missile spell".
    if ( whole(`${HAVE} (?:resistance|resistant) to damage from attacks made with ranged weapons`, clause) ) {
      return rules(rule("GrantResistance", {from: ["ranged-weapon"]}));
    }
    const spell = whole(`${HAVE} (?:immunity|immune) to damage from the ([\\w' ]+) spell`, clause);
    if ( spell ) return rules(rule("Unaffected", {actions: {tagsAny: [`spell:${slugify(spell[1])}`]}}));
    if ( types ) return rules(rule({r: "GrantResistance", i: "GrantImmunity", v: "GrantVulnerability"}[damage[1][0].toLowerCase()], {damageTypes: types}));
    if ( whole("you (?:also )?(?:can't|cannot) be surprised", clause) ) return rules(rule("ConditionImmunity", {conditions: ["surprised"]}));
    const against = whole(`${HAVE} (?:immunity|immune) to (?:being |the )?(${W.CONDITIONS})(?: conditions?)?`, clause) ?? whole(`you (?:also )?(?:can't|cannot) (?:be|become) (${W.CONDITIONS})`, clause);
    // "immune to poison" alone may mean its damage, its condition or both.
    const conditions = against && !/\bpoison\b/i.test(against[1]) && conditionsOf(against[1]);
    return conditions ? rules(rule("ConditionImmunity", {conditions})) : null;
  }
};

const MADE = "(?: (?:that )?you make| made)?";
const PLAIN_ROLLS = {"ac": "defense.ac", "armor class": "defense.ac", "ability check": "check", "saving throw": "save", "initiative": "initiative", "initiative roll": "initiative",
  "death saving throw": "save.death", "attack roll": "attack", "damage roll": "damage", "melee attack roll": "attack.melee", "ranged attack roll": "attack.ranged",
  "spell attack roll": "attack.spell", "weapon attack roll": "attack.weapon", "spell save dc": "dc.spell", "saving throw dcs of your spell": "dc.spell"};
/**
 * The rolls a list names, as statistic domains: "Dexterity (Stealth) and Wisdom (Perception) checks", "any Charisma check
 * you make", "Wisdom checks and saving throws" (that ability's), "AC and saving throws" (all). Null when a word is left over.
 */
function domainsOf(text) {
  const items = text.replace(new RegExp(`${MADE}$`, "i"), "").split(/,? (?:and|or) (?:to |on )?|, (?:to |on )?/i).map(item => item.replace(/^(?:(?:any|all|your|the) )+/i, ""));
  const found = [];
  let noun = null;
  for ( const [index, item] of [...items.entries()].reverse() ) {
    const [, ability, skill, named] = new RegExp(`^(${W.ABILITY})(?: \\((${W.SKILL})\\))?(?: (checks?|saving throws?))?$`, "i").exec(item) ?? [];
    if ( ability ) {
      noun = named ? (/^check/i.test(named) ? "check" : "save") : noun;
      if ( !noun || (skill && (noun !== "check")) ) return null;
      found.unshift(`${noun}.${skill ? skillOf(skill) : abilityOf(ability)}`);
      continue;
    }
    // "Intelligence checks and saving throws": the abilities just named, not every one. After a skill it could be either.
    const other = /^(?:saving throws?|checks?)$/i.test(item) && new RegExp(`^${W.ABILITY}\\b`, "i").test(items[index - 1] ?? "");
    if ( other ) {
      const kind = /^check/i.test(item) ? "check" : "save", names = [];
      for ( let at = index - 1; at >= 0; at-- ) {
        const name = new RegExp(`^(${W.ABILITY})(?: (?:checks?|saving throws?))?$`, "i").exec(items[at])?.[1];
        if ( name ) names.unshift(`${kind}.${abilityOf(name)}`);
        else if ( /\(/.test(items[at]) ) return null;
        else break;
      }
      // Only as "X checks and saving throws": "X and saving throws" would leave X no noun.
      if ( !/(?:checks?|saving throws?)$/i.test(items[index - 1]) ) return null;
      found.unshift(...names);
      noun = null;
      continue;
    }
    noun = null;
    const plain = (/^attack$/i.test(item) && /^damage rolls?$/i.test(items[index + 1] ?? "")) ? "attack" : PLAIN_ROLLS[item.toLowerCase().replace(/s$/, "")];
    if ( !plain ) return null;
    found.unshift(plain);
  }
  return [...new Set(found)];
}

/** What a save is against, as the tags the engine gives it: "being charmed", "spells and other magical effects". Null for anything else. */
function againstOf(text) {
  if ( /^spells$/i.test(text) ) return {tagsAny: ["spell"]};
  if ( /^spells and (?:other )?magical effects$/i.test(text) ) return {tagsAny: ["magical"]};
  if ( /^(?:being knocked|effects that would knock you) prone$/i.test(text) ) return {tagsAny: ["against:prone"]};
  const named = new RegExp(`^(?:being |becoming )?(${W.CONDITIONS})$`, "i").exec(text)?.[1];
  const conditions = named && !/\bpoison\b/i.test(named) && conditionsOf(named);
  return conditions ? {tagsAny: conditions.map(id => `against:${id}`)} : null;
}
/** "you have advantage on Dexterity (Stealth) checks", "... Strength saving throws", "... initiative rolls", "... saving throws against being charmed". */
const rollModes = {
  id: "roll-modes",
  read(clause) {
    const [, mode, on] = whole(`you (?:also )?(?:have|gain) (advantage|disadvantage) on (?:all |any )?(.+)`, clause) ?? [];
    if ( !on ) return null;
    const give = (domains, predicate=null) => rules(rule("RollMode", {domains, mode: mode.toLowerCase()}, predicate));
    if ( /^Constitution saving throws(?: that)?(?: you make| made)? to maintain (?:your )?concentration(?: on (?:a spell|spells))?(?: when you take damage)?$/i.test(on) ) return give(["concentration"]);
    // "... against Elementals and they have Disadvantage on attack rolls against you" (a Ring of Elemental Command).
    const both = / and they have disadvantage on attack rolls against you$/i;
    const target = new RegExp(`^((?:melee |ranged )?attack rolls?)${MADE} against (${TYPES})$`, "i").exec(on.replace(both, ""));
    if ( both.test(on) ) {
      const [own, theirs] = target ? ["attack.targetType", "attack.attackerType"].map(path => typesAt(path, target[2])) : [];
      return (own && theirs) ? rules(rule("RollMode", {domains: domainsOf(target[1]), mode: mode.toLowerCase()}, own),
        rule("RollMode", {domains: ["attacked"], mode: "disadvantage"}, theirs)) : null;
    }
    const against = !target && new RegExp(`^(.*saving throws?)${MADE} (?:against|to (?:avoid|resist)(?: or (?:avoid|resist))?) (.+)$`, "i").exec(on);
    const domains = domainsOf(target?.[1] ?? (against ? against[1] : on));
    const predicate = target ? typesAt("attack.targetType", target[2]) : against ? againstOf(against[2]) : null;
    if ( !domains || ((target || against) && !predicate) || (against && !domains.every(domain => /^save\b/.test(domain))) ) return null;
    // A roll mode is never read on AC, a damage roll or a DC, nor on an attack by its statistic.
    return domains.every(domain => /^(?:check|save|initiative|attack$|attack\.(?:melee|ranged)$)/.test(domain)) ? give(domains, predicate) : null;
  }
};

const HOVER = "( and (?:you )?can hover)?";
/** "you gain a flying speed of 30 feet (and can hover)", "you have a climbing speed equal to your walking speed", "your walking speed increases by 10 feet". */
const movement = {
  id: "movement",
  read(clause) {
    const [, mode, feet, hover] = whole(`you (?:also )?(?:have|gain) a (climb|swim|fly|burrow)(?:m?ing)? speed (?:of (\\d+) feet|equal to your (?:walking )?speed)${HOVER}`, clause) ?? [];
    if ( hover && !/^fly$/i.test(mode) ) return null;
    if ( mode ) return rules(rule("GrantMovement", {mode: mode.toLowerCase(), distance: feet ? Number(feet) : {type: "context", path: "actorSystem.resources.movement.max"}, ...(hover ? {hover: true} : {})}));
    const [, walking, less, more] = whole("your (walking )?(?:movement )?speed (?:increases by|is increased by|is (reduced) by) (\\d+) feet", clause) ?? [];
    return more ? rules(modifier(["resources.movement.max", ...(walking ? [] : ["speed"])], less ? -Number(more) : Number(more))) : null;
  }
};

/** "you gain a +1 bonus to AC", "... to Wisdom (Perception) and initiative rolls", "you take a -5 penalty to Dexterity (Stealth) checks". */
const bonuses = {
  id: "bonuses",
  read(clause, context) {
    const [, size, to] = whole(`you (?:also )?(?:have|gain) an? \\+(\\d+) bonus (?:to|on) (.+)`, clause) ?? [];
    const [, less, from] = whole(`you (?:also )?(?:have|take) an? [-−–](\\d+) penalty (?:to|on) (.+)`, clause) ?? [];
    const domains = (to ?? from) && domainsOf(to ?? from), value = size ? Number(size) : -Number(less);
    // An attack's Modifier is read by its statistic; "damage rolls" alone would be every spell's too.
    if ( !domains || domains.includes("damage") !== domains.includes("attack") ) return null;
    const ac = domains.filter(domain => domain === "defense.ac"), rolls = domains.filter(domain => domain !== "defense.ac");
    // A template's enchantment gives its armor the bonus.
    if ( ac.length && !clause.outcome && (context?.items ?? []).some(item => item.system?.definition?.enchant) ) return null;
    return rules(...[ac, rolls].filter(list => list.length).map(list => modifier(list, value)));
  }
};

/** "your Strength score increases by 2, to a maximum of 20", "your Constitution score changes to 19, unless it's already higher". */
const abilityScore = {
  id: "ability-score",
  read(clause) {
    const [, raised, by, most] = whole(`your (${W.ABILITY}) score increases by (\\d+),? (?:to|up to) a maximum of (\\d+)`, clause) ?? [];
    if ( raised ) return rules(rule("AbilityScore", {ability: abilityOf(raised), mode: "add", value: Number(by), maximum: Number(most)}));
    const [, set, score] = whole(`your (${W.ABILITY}) score (?:is|becomes|changes to) (\\d+)(?:,? \\(?unless it(?:'s| is) already (?:\\2 or )?higher\\)?|\\. (?:It|The [\\w' -]{1,30}|This(?: [\\w' -]{1,30})?) has no effect on you if (?:your (?:\\1)(?: score)?|it) is already \\2 or higher(?: without it)?)`, clause) ?? [];
    return set ? rules(rule("AbilityScore", {ability: abilityOf(set), mode: "upgrade", value: Number(score)})) : null;
  }
};

const LANGUAGE = `(?:${[...LANGUAGES.standard, ...LANGUAGES.rare].filter(name => !["sign", "deep", "cant"].includes(name)).join("|")})`;
/** "you have darkvision out to a range of 60 feet", "you can understand and speak Draconic", "you have telepathy out to 60 feet", "you ignore difficult terrain". */
const senses = {
  id: "senses",
  read(clause) {
    const [, sense, feet] = whole(`you (?:also )?(?:have|gain) (darkvision|blindsight|tremorsense|truesight)(?: out)? (?:to(?: a range of)?|within|with a range of) (\\d+) feet`, clause) ?? [];
    if ( sense ) return rules(rule("GrantSense", {sense: sense.toLowerCase(), range: Number(feet)}));
    const reach = whole(`you (?:also )?(?:have|gain) telepathy (?:(?:out )?to(?: a range of)?|with a range of) (\\d+) feet`, clause)?.[1];
    if ( reach ) return rules(rule("GrantLanguage", {language: "telepathy", range: Number(reach)}));
    const known = whole(`you (?:also )?know (${LANGUAGE})`, clause)?.[1];
    if ( known ) return rules(rule("GrantLanguage", {language: known.toLowerCase()}));
    const [, verbs, named] = whole(`you (?:also )?(?:can|know how to) (speak and understand|understand and speak|speak, read,? and write|read, speak,? and write|read, write,? and speak) (${LANGUAGE}(?: and ${LANGUAGE})?|all languages|any language)`, clause) ?? [];
    if ( !named ) return null;
    const languages = /language/i.test(named) ? ["any"] : named.toLowerCase().split(" and ");
    return rules(...languages.map(language => rule("GrantLanguage", {language, ...(/\bread\b/i.test(verbs) ? {} : {spokenOnly: true})})));
  }
};
const terrain = {
  id: "difficult-terrain",
  read(clause) {
    const made = "difficult terrain(?: (?:created|caused|made|composed) (?:by|of) (ice|snow|sand|webs?)(?: (?:or|and) (ice|snow|sand|webs?))?)?";
    const found = whole(`you (?:also )?(?:ignore|are unaffected by) ${made}`, clause) ?? whole(`${made} (?:doesn't cost|costs) you (?:no )?extra movement`, clause);
    if ( !found ) return null;
    const kinds = found.slice(1).filter(Boolean).map(kind => `terrain.ignore.${kind.toLowerCase().replace(/^webs$/, "web")}`);
    return rules(modifier(kinds.length ? kinds : ["terrain.ignore"], 1));
  }
};

/** "This armor sheds bright light in a 10-foot radius and dim light for an additional 10 feet": lit always, not one lit or put out. */
const light = {
  id: "light",
  read(clause, context) {
    const area = "(?:in a (\\d+)-foot radius|out to (\\d+) feet)";
    const found = whole(`${W.THING} (?:also )?(?:sheds?|emits?|casts?|gives? off) (?:bright light ${area} and )?dim light (?:${area}|for (?:an additional|another) (\\d+) feet)`, clause);
    if ( !found || /\b(?:lit|flames?|fire|candles?|light|gem|runes?|creature|target)\b(?=.*\b(?:sheds?|emits?|casts?|gives?)\b)/i.test(clause.text.split(/ (?:sheds?|emits?|casts?|gives?) /i)[0] + " sheds") ) return null;
    if ( /\b(?:extinguish|snuff|douse|ignite|while (?:it(?:'s| is) )?lit|command word|(?:light|unlight|turn) (?:it|the \w+)|if (?:it|the(?! (?:target|creature)\b)))/i.test(textOf(context)) ) return null;
    const bright = Number(found[1] ?? found[2] ?? 0), dim = Number(found[3] ?? found[4] ?? 0), more = Number(found[5] ?? 0);
    if ( more && !bright ) return null;
    return rules(rule("GrantLight", {bright, dim: dim || (bright + more), ...(/\bthe light is sunlight\b/i.test(textOf(context)) ? {sunlight: true} : {})}));
  }
};

/** "undead have disadvantage on attack rolls against you", "ranged attacks against you are made with disadvantage". */
const attackedModes = {
  id: "attacked-modes",
  read(clause) {
    // By the attack's own tag, as no domain tells a spell's.
    if ( whole("spell attack(?:s| rolls) (?:have disadvantage against you|against you have disadvantage)", clause) ) {
      return rules(rule("RollMode", {domains: ["attacked"], mode: "disadvantage"}, {tagsAny: ["spell"]}));
    }
    const [, types, kind] = whole(`(${TYPES}) have disadvantage on (melee |ranged )?attack rolls against you`, clause) ?? [];
    const by = types && typesAt("attack.attackerType", types);
    const all = !types && whole("(?:creatures have disadvantage on (melee |ranged )?attack rolls against you|(melee |ranged )?attack(?:s| rolls)(?: made)? against you (?:are made with|have) disadvantage)", clause);
    if ( !by && !all ) return null;
    const type = (kind ?? all?.[1] ?? all?.[2] ?? "").trim().toLowerCase();
    return rules(rule("RollMode", {domains: [type ? `attacked.${type}` : "attacked"], mode: "disadvantage"}, by));
  }
};

/** "your hit point maximum increases by 10". */
const hitPoints = {
  id: "hit-point-maximum",
  read(clause) {
    const more = whole("your (?:hit point maximum|maximum hit points) (?:increases?|(?:is|are) increased) by (\\d+)", clause)?.[1];
    return more ? rules(modifier(["resources.health.max"], Number(more))) : null;
  }
};

const EXTRA = `an (?:extra|additional) (${W.DICE}) (${W.DAMAGE}) damage`;
const HITS = {"unarmed strike": {tagsAny: ["unarmed"]}, "weapon attack": null, "melee weapon attack": {tagsAny: ["melee"]}, "ranged weapon attack": {tagsAny: ["ranged"]}};
/** "your unarmed strikes deal an extra 1d4 cold damage", "any creature you hit with a melee weapon attack takes an extra 1d6 fire damage", "your weapon attacks score a critical hit on a roll of 19 or 20". */
const holderAttacks = {
  id: "holder-attacks",
  read(clause) {
    const kinds = Object.keys(HITS).join("|");
    const found = whole(`your (${kinds})s (?:also )?deal ${EXTRA}(?: on a hit)?`, clause) ?? whole(`any (?:target|creature) you hit with an? (${kinds}) takes ${EXTRA}(?: from the attack)?`, clause);
    if ( found ) return rules(rule("ExtraDamage", {domains: ["damage.weapon"], expression: diceOf(found[2]), damageType: found[3].toLowerCase()}, structuredClone(HITS[found[1].toLowerCase()])));
    const [, kind, least] = whole("your (weapon |spell )?(?:attacks|attack rolls) score a critical hit on a (?:d20 )?roll of (\\d+)(?: or 20|[-–]20)", clause) ?? [];
    return least ? rules(rule("RollOutcome", {domains: [kind ? `attack.${kind.trim().toLowerCase()}` : "attack"], outcome: "critical-range", threshold: Number(least)})) : null;
  }
};

/** Damage of a type anywhere in the item's converted data but its attacks' own dice: `[{expression, everywhere}]`. */
function dealtAlready(context, type) {
  const extra = definition => (definition?.damage ?? []).filter(part => (part.damageType === type) && (part.provenance !== "weapon-base"));
  const others = context.items.filter(item => !context.attacks.includes(item)).flatMap(item => extra(item.system?.definition));
  const ruled = context.items.flatMap(item => item.system?.ruleElements ?? []).flatMap(own => [...extra(own.data?.action), ...((own.type === "ExtraDamage") && (own.data.damageType === type) ? [own.data] : [])]);
  const parts = context.attacks.map(item => extra(item.system.definition));
  return {any: Boolean(others.length || ruled.length || parts.flat().length),
    every: expression => !ruled.length && parts.every(own => (own.length === 1) && (JSON.stringify(own[0].expression) === JSON.stringify(expression)))};
}
// Under a property's name either may be one form's alone, and the item's attacks are all of its forms'.
/** "The dagger deals an extra 1d4 poison damage to any target it hits", "A fiend or undead hit by this weapon takes an extra 2d6 radiant damage". */
const ownDamage = {
  id: "own-damage",
  read(clause, context) {
    if ( clause.outcome || clause.property || !context?.attacks?.length ) return null;
    const hit = `((?:target|creature)s?|${TYPES})`;
    const [, dice, type, whom] = whole(`${W.THING} (?:also )?deals? ${EXTRA} (?:to (?:any |each |a |an )?${hit} (?:(?:that )?(?:it|they) hits?|hit (?:by|with) (?:it|them))|on a hit)`, clause)
      ?? whole(`attacks (?:made )?with ${W.THING} deal ${EXTRA}(?: to any ${hit} (?:they hit|hit by (?:it|them))| on a hit)?`, clause) ?? [];
    const [, taker, more, of] = whole(`(?:any |each |an? )?${hit} (?:(?:that's |that is |that are )?(?:hit|struck) (?:by|with)|you hit with) ${W.THING} takes? ${EXTRA}(?: from the attack)?`, clause)
      ?? whole(`any ${hit} it hits takes? ${EXTRA}`, clause) ?? [];
    const amount = dice ?? more;
    if ( !amount ) return null;
    const damageType = (type ?? of).toLowerCase(), expression = diceOf(amount), who = whom ?? taker ?? "target";
    const any = /^(?:target|creature)s?$/i.test(who), at = any ? null : typesAt("attack.targetType", who);
    if ( !any && !at ) return null;
    const dealt = dealtAlready(context, damageType);
    // Its converted attacks roll it already, each of them: nothing to add. Rolled by only some, or otherwise, it is unclear.
    if ( dealt.any ) return (any && dealt.every(expression)) ? {} : null;
    return {attackRules: [rule("ExtraDamage", {domains: ["damage"], expression, damageType}, at)]};
  }
};
/** "you gain a +1 bonus to attack and damage rolls made with this magic weapon": the attacks' own, less what their data has. */
const ownBonus = {
  id: "own-bonus",
  read(clause, context) {
    if ( clause.outcome || clause.property || !context?.attacks?.length ) return null;
    const [, size, on] = whole(`you (?:also )?(?:have|gain) a \\+(\\d) bonus to (?:the )?(attack|damage|attack and damage) rolls (?:you make |made )?(?:with|using) (?:this|these|it|them|the)(?: [\\w-]+){0,3}?`, clause) ?? [];
    return size ? {attackRules: on.toLowerCase().split(" and ").map(domain => modifier([domain], Number(size)))} : null;
  }
};

const IN_AURA = /^(?:defense|save|check|attack|initiative)\b/;
/** "you and friendly creatures within 10 feet of you have advantage on saving throws against being frightened": what an Aura carries. */
const aura = {
  id: "aura",
  read(clause, context) {
    const [, feet, gives] = whole("you and (?:any |all )?(?:friendly creatures|(?:your )?allies|creatures friendly to you) within (\\d+) feet of you ((?:have|gain|are|can't|cannot) .+)", clause) ?? [];
    const given = feet && SINGLE.map(reader => reader.read({...clause, outcome: "aura", text: `you ${gives}`}, context)).find(Boolean)?.ruleElements;
    if ( !given?.every(({type, data}) => (type === "ConditionImmunity") || (["Modifier", "RollMode"].includes(type) && data.domains.every(domain => IN_AURA.test(domain)))) ) return null;
    return rules(rule("Aura", {radius: Number(feet), affects: "allies", ruleElements: given.map((entry, index) => ({schemaVersion: 1, id: `aura-${index + 1}`, ...entry}))}));
  }
};

/** What reads one part on its own; `aura` and `several` read parts with these. */
const SINGLE = [defenses, rollModes, movement, bonuses, abilityScore, senses, terrain, light, attackedModes, hitPoints, holderAttacks, ownDamage, ownBonus];

/** An item's whole text, its own words, its flavour and its notes to its GM left out. */
const textOf = context => String(context?.items?.[0]?.system?.description ?? "").replace(/<section\b[^>]*\bclass="secret[^>]*>.*?<\/section>/gis, " ").replace(/<(?:strong|b)>(?:<[^>]*>|\s)*Flavou?r\b.*$/is, "").replace(/<[^>]*>/g, " ").replace(/[’]/g, "'");
/** The whole item works only sometimes: "The cloak doesn't work underwater", "Its magic is dormant by day". */
const WORKS_NOT = /(?:^\s*|[.!?]\s+|However, )(?:It|Its magic|(?:[Tt]his|[Tt]he) (?!property|effect|benefit|spell)[\w'-]+(?: magic)?) (?:(?:doesn't|does not|only|no longer|never|can't|cannot) (?:work|function)s?|(?:stops|ceases to) (?:work|function)(?:ing)?|(?:works|functions) only|has no (?:power|magic)|is (?:inert|dormant|powerless|suppressed)|sleeps)\b/;
/** Another sentence takes the benefit away again: what gives it reads as if it were always had. */
const TAKEN_BACK = /\byou (?:don't|do not|can't|no longer|lose) (?:gain |have |get |benefit from )?(?:this|these|the|that) (?:benefits?|bonus|effects?|propert(?:y|ies))\b/i;

const HOLDING = "(?:attuned to|wearing|holding|carrying|wielding)";
/** Being worn, held, attuned or on its holder's person, however it is said: what its gear's rules ask for already. */
const HELD = new RegExp(`^(?:while|as long as) (?:(?:you(?:'re| are) )?${HOLDING} ${W.THING}(?:,? and ${HOLDING} (?:it|them))?|${W.THING} (?:is|are) (?:on your person|worn|held)),? (?=(?:you|your)\\b)`, "i");
const HELD_INSIDE = new RegExp(` while (?:you(?:'re| are)? )?(?:${HOLDING}|wear|hold|carry|wield) ${W.THING}(?=,|\\.|$| in addition to| as well as | and (?:you|have|gain|are|can|can't)\\b)`, "i");
const unheld = (text, name) => [HELD, HELD_INSIDE].reduce((left, pattern) => left.replace(pattern, said => (isItself(said.replace(/,? (?:and \w+ (?:it|them)|(?:is|are) (?:on your person|worn|held))\W*$/i, ""), name) ? "" : said)), text);
/** Situations a rule's predicate can tell, with the rules that see it there. */
const ROLLED = ({type, data}) => ["RollMode", "GrantResistance", "GrantImmunity", "ConditionImmunity"].includes(type) || ((type === "Modifier") && data.domains.every(domain => IN_AURA.test(domain)));
const SITUATIONS = [
  ["you(?:'re| are) (?:wearing no|not wearing(?: any)?) armor(?: and (?:using no|not using a|wielding no|not wielding a) shield)?", said => ({wearing: {armor: false, ...(/shield/i.test(said) ? {shield: false} : {})}}), ({type}) => ["Modifier", "RollMode", "GrantMovement"].includes(type)],
  ["you(?:'re| are)(?: not|n't) incapacitated|you aren't incapacitated", () => ({missingCondition: "incapacitated"}), ROLLED],
  ["(?:you(?:'re| are) )?underwater", () => ({equals: {path: "environment.water", value: true}}), ({type}) => ["RollMode", "GrantResistance"].includes(type)]
];
/** A clause's text without the situation it names, and that situation: `{text, predicate, sees, last}`. */
function situated(text) {
  for ( const [source, predicate, sees] of SITUATIONS ) {
    const first = new RegExp(`^(?:while|if|as long as) (${source}), (.+)$`, "i").exec(text);
    if ( first ) return {text: first[2], predicate: predicate(first[1]), sees};
    const last = new RegExp(`^([^.]+?)(,)? (?:while|if|as long as|provided(?: that)?) (${source})$`, "i").exec(text);
    // "A and B while C" may mean B alone.
    if ( last ) return {text: last[1], predicate: predicate(last[3]), sees, alone: !last[2]};
  }
  return {text};
}

const RARITIES = {uncommon: "uncommon", rare: "rare", "very rare": "veryRare", legendary: "legendary"};
const BY_RARITY = String.raw`\+(\d+) \((uncommon|rare|very rare|legendary)\)`;
/** "+1 (rare), +2 (very rare), or +3 (legendary)" as this item's own, by its rarity; left as it is when none is. */
const ofRarity = (text, rarity) => text.replace(new RegExp(`${BY_RARITY}(?:(?:,? or |, )${BY_RARITY})*`, "gi"), all => {
  const own = [...all.matchAll(new RegExp(BY_RARITY, "gi"))].find(([, , named]) => RARITIES[named.toLowerCase()] === rarity);
  return own ? `+${own[1]}` : all;
});

const SECOND = "\\+\\d|advantage on|disadvantage on|resistance to|immunity to|vulnerability to|darkvision|blindsight|tremorsense|truesight";
const JOINT = new RegExp(`(?:,? (?:and|as well as) |, )(?=(?:you|your|it|they|have|gain|are|can(?! hover)|can't|when(?:ever)?|the first time|any|targets|creatures|spell attack)\\b|(?:an? )?(?:${SECOND}))`, "i");
/** A part not read may only be named when it says nothing about the others: no limit, or an event of its own. */
const LIMITED = /\b(?:if|while|when(?:ever)?|until|for (?:up to )?(?:\d|one)|unless|during|as long as|once|only|provided|except|but|instead|otherwise|suppressed|no longer|ends?|lose|benefits?|becomes?|doubled|maximized)\b|,? both\b|, each\b|\b(?:(?<!daily )at (?:night|day|dawn|dusk|noon|midnight|sea)|by (?:day|night)|between|in (?:dim|bright|sun|moon|star|day|dark|total|direct|the)\w*)\b/i;
/** ... nor may a benefit in words of its own be one, unless they say what its roll or its danger is: "A and B in the rain" may mean both. */
const OWN_WORDS = /^(?:against|as a result of|from|made|that)\b/i;
/** A later sentence speaks of the ones before it, unless it is known not to. */
const HARMLESS = /^(?:this|the) (?:armor|shield) (?:doesn't|does not) impose disadvantage on Dexterity \(Stealth\) checks$/i;
const EVENT = /^(?:when(?:ever)?|the first time)\b/i;
/** A sentence's parts; what follows an event is that event's, however many verbs it has. */
function partsOf(sentence) {
  const event = /(?:,? and |, )(?=(?:when(?:ever)?|the first time)\b)/i.exec(sentence);
  return event ? [...sentence.slice(0, event.index).split(JOINT), sentence.slice(event.index + event[0].length)] : sentence.split(JOINT);
}

const several = {
  id: "several",
  read(clause, context) {
    const said = ofRarity(unheld(clause.text.replace(/\.$/, ""), context?.name), context?.items?.[0]?.flags?.wildpath?.rarity)
      .replace(/(?:\. This bonus is|,?) in addition to the (?:shield|armor)'s normal (?:bonus to )?AC\b/i, "").replace(/\b(you)'re\b/gi, "$1 are").replace(/, which (?:also )?(?=(deals|has|is|deal|have|are)\b)/gi, (_, verb) => `, and ${/s$/i.test(verb) ? "it" : "they"} `);
    const {text, predicate, sees, alone} = situated(said);
    const [first, ...later] = sentencesOf(text).map(sentence => sentence.replace(/\.$/, ""));
    const joined = partsOf(first);
    if ( predicate && (later.length || (alone && (joined.length > 1))) ) return null;
    const parts = [...joined.map((part, index) => (!index || /^(?:you|your|it|they|when(?:ever)?|the first time|any|targets|creatures|spell attack)\b/i.test(part)) ? part
      : `you ${/^(?:have|gain|are|can|can't)\b/i.test(part) ? "" : "have "}${part}`), ...later];
    const one = part => SINGLE.concat(aura).map(reader => reader.read({...clause, text: part}, context)).find(Boolean) ?? null;
    const read = parts.map(one);
    // The first part carries any condition of the sentence: unread, none of it is.
    if ( !read[0] ) return null;
    const left = parts.filter((_, index) => !read[index]);
    const qualified = part => { const said = part.split(" "); return said.some((word, index) => index && !OWN_WORDS.test(word === "as" ? said.slice(index).join(" ") : word) && one(said.slice(0, index).join(" ").replace(/,$/, ""))); };
    if ( left.some(part => later.includes(part) ? !HARMLESS.test(part) : (!EVENT.test(part) && (LIMITED.test(part) || qualified(part)))) ) return null;
    const given = key => read.flatMap(pieces => pieces?.[key] ?? []);
    if ( predicate && (given("attackRules").length || !given("ruleElements").every(entry => sees(entry) && !entry.predicate)) ) return null;
    return {ruleElements: given("ruleElements").map(entry => (predicate ? {...entry, predicate: structuredClone(predicate)} : entry)),
      ...(given("attackRules").length ? {attackRules: given("attackRules")} : {}), ...(left.length ? {rest: left.join(". ")} : {})};
  }
};

/**
 * Whether the item's converted data has a Modifier on the same roll, or a Speed or sense of the same kind, that says something
 * else (another value, only in a situation, no hovering): one beside it would count twice, one left out would be lost. A
 * Shield's AC holds its own 2.
 */
function clashes({ruleElements=[], attackRules=[]}, context) {
  const usual = /\bshield's normal\b/i.test(textOf(context)) ? 2 : 0;
  const against = (given, held) => given.some(({type, data, predicate}) => (type === "Modifier") && held.some(own => (own.type === "Modifier") && own.data.domains?.some(domain => data.domains.includes(domain))
    && ((own.data.value !== data.value + (data.domains.includes("defense.ac") ? usual : 0)) || (JSON.stringify(own.predicate ?? null) !== JSON.stringify(predicate ?? null)))));
  const kindOf = ({mode, sense}) => mode ?? sense;
  if ( ruleElements.some(({type, data}) => ["GrantMovement", "GrantSense"].includes(type) && (context?.gear?.system.ruleElements ?? []).some(own => (own.type === type) && (kindOf(own.data) === kindOf(data))
    && Object.entries(data).some(([key, value]) => JSON.stringify(own.data[key]) !== JSON.stringify(value)))) ) return true;
  return against(ruleElements, context?.gear?.system.ruleElements ?? []) || against(attackRules, (context?.attacks ?? []).flatMap(item => item.system.ruleElements ?? []));
}

export const PASSIVE_READERS = [...SINGLE, aura, several].map(({id, read}) => ({id, read(clause, context) {
  if ( TAKEN_BACK.test(textOf(context)) || WORKS_NOT.test(textOf(context)) ) return null;
  const pieces = read(clause, context);
  // A use's effect stands beside what its item gives.
  return (pieces && !clause.outcome && clashes(pieces, context)) ? null : pieces;
}}));
