import {createHash} from "node:crypto";
import {slugify} from "./dnd5e-to-wildpath.mjs";

/**
 * A Griffon's Saddlebag item read from its PDF (read-saddlebag-pdf.py: name, type line, body HTML) as dnd5e Items, so the
 * one converter (dnd5e-to-wildpath.mjs) makes WildPath's of it as it does of the publisher's own modules. Only what the
 * book's set phrases say outright is made a rule; the whole text stays the description, for what is by hand.
 */

const RARITY = {common: "common", uncommon: "uncommon", rare: "rare", "very rare": "veryRare", legendary: "legendary", artifact: "artifact"};
const DAMAGE = "acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder";
export const ABILITIES = {strength: "str", dexterity: "dex", constitution: "con", intelligence: "int", wisdom: "wis", charisma: "cha"};
const ABILITY = Object.keys(ABILITIES).map(name => name[0].toUpperCase() + name.slice(1)).join("|");
const COUNTS = {a: 1, an: 1, one: 1, once: 1, two: 2, twice: 2, three: 3, four: 4, five: 5, six: 6};
export const count = word => COUNTS[String(word).toLowerCase()] ?? (Number(word) || null);

/** The bases a type line's group means, by dnd5e's base item. */
const LIGHT = ["padded", "leather", "studded"];
const MEDIUM = ["hide", "chainshirt", "scalemail", "breastplate", "halfplate"];
const HEAVY = ["ringmail", "chainmail", "splint", "plate"];
const GROUPS = {sword: ["greatsword", "longsword", "rapier", "scimitar", "shortsword"], axe: ["battleaxe", "greataxe", "handaxe"],
  bow: ["longbow", "shortbow"], crossbow: ["handcrossbow", "heavycrossbow", "lightcrossbow"], hammer: ["lighthammer", "maul", "warhammer"]};
const AMMUNITION = {arrow: "arrow", bolt: "crossbowBolt", "crossbow bolt": "crossbowBolt", needle: "blowgunNeedle", "blowgun needle": "blowgunNeedle",
  "sling bullet": "slingBullet", "firearm bullet": "firearmBullet", bullet: "firearmBullet"};
const SPELLED = {"half plate": "halfplate", "studded leather": "studded", "crossbow, heavy": "heavycrossbow", "crossbow, light": "lightcrossbow",
  "crossbow, hand": "handcrossbow"};

/** Plain words of a piece of HTML. */
export const words = html => String(html).replace(/<\/(?:p|li|td|th|tr)>/g, " ").replace(/<[^>]+>/g, "").replaceAll("&amp;", "&").replaceAll("&lt;", "<")
  .replaceAll("&gt;", ">").replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
/** A name for comparing: its letters and digits alone. */
export const nameKey = name => words(name).toLowerCase().replace(/[^a-z0-9]/g, "");
const idOf = text => createHash("sha1").update(text).digest("base64").replace(/[^A-Za-z0-9]/g, "").padEnd(16, "0").slice(0, 16);

/** A type line's parts: "Weapon (any sword), rare (requires attunement by a paladin)". */
export function typeLine(line) {
  const attunement = /\(requires attunement[^)]*\)/i.exec(line)?.[0] ?? null;
  const found = /^([A-Z][a-z]+(?: item)?)(?:\s*\((.*?)\))?,\s*(.*)$/.exec(line.replace(attunement ?? "", "").trim());
  if ( !found ) throw new Error(`Not a type line: "${line}"`);
  const named = found[3].toLowerCase().match(/very rare|uncommon|common|rare|legendary|artifact/g) ?? [];
  return {kind: found[1].toLowerCase(), base: found[2]?.toLowerCase() ?? "", rarity: RARITY[named[0]] ?? "", varies: (named.length !== 1), attunement};
}

/** The base items a type line's brackets name, by dnd5e's base item, of those `gear` has (weapons and armor by base). */
export function basesOf({kind, base}, gear) {
  const known = Object.keys(gear);
  if ( kind === "armor" ) {
    if ( base === "shield" ) return ["shield"];
    const [groups, except] = base.split(/, but not /);
    const grouped = [[/light/, LIGHT], [/medium/, MEDIUM], [/heavy/, HEAVY]].flatMap(([words, list]) => (words.test(groups) ? list : []));
    if ( grouped.length ) return grouped.filter(entry => entry !== nameKey(except ?? ""));
  }
  if ( kind === "weapon" ) {
    if ( base === "crossbow, heavy or light" ) return ["heavycrossbow", "lightcrossbow"];
    const any = /^any(?: (.*))?$/.exec(base);
    if ( any && !any[1] ) return known.filter(entry => gear[entry].type === "weapon");
    if ( any?.[1] === "melee weapon" ) return known.filter(entry => (gear[entry].type === "weapon") && gear[entry].system.type.value.endsWith("M"));
    if ( any && GROUPS[any[1]] ) return GROUPS[any[1]];
  }
  const names = SPELLED[base] ? [base] : base.split(/,? (?:or|and) |, /);
  return names.map(name => SPELLED[name] ?? nameKey(name)).filter(name => known.includes(name));
}

const ammunitionOf = ({kind, base}) => ((kind !== "weapon") ? [] : /^any ammun/.test(base) ? ["arrow", "crossbowBolt", "blowgunNeedle", "slingBullet", "firearmBullet"]
  : base.split(" or ").map(name => AMMUNITION[name]).filter(Boolean));

/** The first uses a text says come back: `{max, recovery}` in dnd5e's shape, or null. */
export function usesOf(text) {
  const charges = /\b(?:has|have|holds?|contains?) (?:a maximum of |up to )?(\d+) charges\b/i.exec(text)
    ?? /\bgains? [^.]{0,60}?\bcharges?\b[^.]*?\bmaximum of (\d+) (?:total )?charges\b/i.exec(text);
  if ( charges ) {
    const regain = /\bregains? (all(?: of its)?|\d+d\d+(?: ?\+ ?\d+)?|\d+|one|two|three)\b[^.]{0,40}\bcharges?\b[^.]*?\b(?:dawn|dusk|midnight|sunset|sunrise)\b/i.exec(text)
      ?? /\bregains? (all)\b[^.]{0,30}\bcharges\b[^.]*?\b(long|short) rest\b/i.exec(text);
    const period = /\blong rest\b/i.test(regain?.[0] ?? "") ? "lr" : /\bshort rest\b/i.test(regain?.[0] ?? "") ? "sr" : /dusk|sunset/i.test(regain?.[0] ?? "") ? "dusk" : "dawn";
    const all = /^all/i.test(regain?.[1] ?? "");
    return {max: charges[1], recovery: regain ? [all ? {period, type: "recoverAll"} : {period, type: "formula",
      formula: /^\d+d/.test(regain[1]) ? regain[1].replace(/\s/g, "") : String(count(regain[1]))}] : []};
  }
  return null;
}

/** How often a use's own words let it be used, when it spends no charge: "can't ... again until the next dawn". */
export function limitOf(text) {
  const times = /\bcan (?:be used|use (?:this|it)[^.]{0,40}?|do so|cast[^.]{0,60}?) (twice|(?:two|three|four|five|\d+) times)\b[^.]*\b(?:regains?|dawn|rest)\b/i.exec(text);
  const again = /\b(?:can(?:'|no)t|can't) (?:be (?:used|cast|activated)|do so|use|cast|benefit|perform|transform|speak)?[^.]{0,80}?\bagain until\b[^.]*?\b(dawn|dusk|short (?:or long )?rest|long rest)\b/i.exec(text);
  if ( !times && !again ) return null;
  const when = again?.[1] ?? /\b(dawn|dusk|short (?:or long )?rest|long rest)\b/i.exec(text.slice(times.index))?.[1] ?? "dawn";
  const period = /short/i.test(when) ? "sr" : /long/i.test(when) ? "lr" : when.toLowerCase();
  return {max: String(times ? count(times[1].split(" ")[0]) : 1), spent: 0, recovery: [{period, type: "recoverAll"}]};
}

/** Where a new use starts in a paragraph, and what it costs. */
export const USE = /\b(?:(?:use|take|using|spend|spending|taking) (?:an?|your) (Magic action|bonus action|reaction|action)|as an? (?:separate )?(Magic action|bonus action|reaction|action)|(?:using|use) your (reaction|action))\b/i;
export const USED_BY_OTHERS = /\b(?:creature|target|it|they|ally|attacker|else|person|wearer|humanoid|anyone|foe|monster) (?:\w+ ){0,6}?(?:can |must |may )?(?:then )?(?:use|uses|take|takes)\b|\b(?:use|uses) (?:its|their) (?:re)?action\b/i;
export const costOf = match => { const kind = (match[1] ?? match[2] ?? match[3]).toLowerCase(); return /bonus/.test(kind) ? "bonus" : /reaction/.test(kind) ? "reaction" : "action"; };

/** The charges a use's words spend: `{value, max?, more?}`, or null. */
export function chargesSpent(text) {
  const found = /\bexpend(?:s|ing)? (?:(up to) )?(\d+|an?|one|two|three|four|five|all|any number)( or more)?(?: of)?(?: (?:its|the|this|that|your)(?: [\w'-]+){0,4}?)?(?: remaining| expended)? charges?\b/i.exec(text);
  if ( !found ) return null;
  const value = count(found[2]);
  if ( found[1] ) return {value: 1, max: value};
  if ( found[3] || !value ) return {value: value ?? 1, max: null, more: true};
  return {value};
}

const dice = text => { const [, number, denomination, bonus] = /(\d+)d(\d+)(?: ?\+ ?(\d+))?/.exec(text); return {number: Number(number), denomination: Number(denomination), bonus: bonus ?? "", types: [], custom: {enabled: false, formula: ""}, scaling: {mode: "", number: 1}}; };
const part = (roll, type) => ({...dice(roll), types: [type.toLowerCase()]});

/** An area or a reach a use's words give, as a dnd5e target and range. */
export function reach(text) {
  const area = /\b(\d+)-foot(?:-radius|-wide)?,? (sphere|cone|cube|line|cylinder|radius|emanation)\b/i.exec(text) ?? /\b(\d+)-foot-(radius)\b/i.exec(text);
  const wide = /\b(\d+)-foot-wide,? (?:and )?(\d+)-foot-long line\b/i.exec(text) ?? /\b(\d+)-foot-wide line that's (\d+) feet long\b/i.exec(text);
  const long = /\bline that(?:'s| is) (\d+) feet long and (\d+) feet wide\b/i.exec(text) ?? /\b(\d+)-foot(?:-long)? line that(?:'s| is) (\d+) feet wide\b/i.exec(text)
    ?? /\bline (\d+) feet long and (\d+) feet wide\b/i.exec(text) ?? (wide && [wide[0], wide[2], wide[1]]);
  const each = /\b(?:each|every|all|any)\b[^.]{0,60}?\b(?:creatures?|targets?|enem(?:y|ies))\b[^.]{0,50}?\bwithin (\d+) feet of (you|the|it|that|where)\b/i.exec(text);
  const away = /\bwithin (\d+) feet of (?:you|the \w+)\b(?! or)/i.exec(text) ?? /\bup to (\d+) feet (?:away|from you)\b/i.exec(text);
  const touch = /\byou (?:can )?touch\b/i.test(text);
  const template = long ? {type: "line", size: long[1], width: long[2], units: "ft"}
    : area ? {type: {sphere: "sphere", cone: "cone", cube: "cube", line: "line", cylinder: "cylinder", radius: "sphere", emanation: "radius"}[area[2].toLowerCase()], size: area[1], units: "ft"}
      : each ? {type: (each[2].toLowerCase() === "you") ? "radius" : "sphere", size: each[1], units: "ft"} : {};
  const fromUser = ["cone", "line", "radius"].includes(template.type) || /\bcentered on (?:you|yourself)\b/i.test(text);
  const range = fromUser ? {units: "self"} : (away && !(each && (away.index === each.index))) ? {value: away[1], units: "ft"} : touch ? {units: "touch"} : {units: template.type ? "spec" : ""};
  return {target: {template, affects: template.type ? {type: "creature", choice: /\bof your choice\b/i.test(text)} : {type: "", count: ""}, prompt: true, override: false},
    range: {...range, override: false}};
}

const SAVE = new RegExp(String.raw`\bDC (\d+) (${ABILITY})(?: or (${ABILITY}))? sav(?:ing throw|e)\b`, "i");
const FAIL_DAMAGE = new RegExp(String.raw`\b(\d+d\d+(?: ?\+ ?\d+)?) (?:extra )?(${DAMAGE})\b(?: or (?:${DAMAGE}))? damage\b`, "gi");
/** The save a use's words ask, with its damage and what a success leaves of it. */
function saveOf(text) {
  const found = SAVE.exec(text);
  if ( !found ) return null;
  const after = text.slice(Math.max(0, found.index - 160));
  // Damage the save is about: not what a later turn or another hit deals.
  const said = after.split(/(?<=\.)\s/).filter(sentence => !/\b(?:start|end) of (?:each|its|their|every)\b|\bwhenever\b|\bwhen you hit\b/i.test(sentence)).join(" ");
  const parts = [...said.matchAll(FAIL_DAMAGE)].slice(0, 2).map(match => part(match[1], match[2]));
  const half = /\bhalf as much\b|\bhalf (?:the |that )?damage\b/i.test(after);
  return {save: {ability: [found[2], found[3]].filter(Boolean).map(name => ABILITIES[name.toLowerCase()]), dc: {calculation: "", formula: found[1]}},
    damage: {onSave: half ? "half" : "none", parts}};
}

/** The spells a use's words cast, each with its own cost, level and DC: `[{key, cost, level, dc}]`. */
function castsOf(html, spells) {
  const found = [];
  for ( const sentence of html.split(/(?<=[.!])\s+(?=[A-Z<])/) ) {
    const cast = /\b(?:to|can(?: also| then| instead)?|be used to|and|or|by|you|cause \w+ to) cast\b|\bcasting\b|\bcasts\b/i.exec(words(sentence));
    if ( !cast ) continue;
    const pieces = sentence.split(/<em>(.*?)<\/em>/);
    for ( let at = 1; at < pieces.length; at += 2 ) {
      const before = words(pieces.slice(0, at).join(" ")).slice(-90), after = words(pieces[at + 1] ?? "");
      const spell = nameKey(pieces[at]);
      if ( !spells[spell] || !/\bcast(?:s|ing)?\b/i.test(words(pieces.slice(0, at).join(" "))) ) continue;
      // "targeted by the remove curse spell", "as if by", "when you cast": a spell named, not cast from it.
      if ( /\b(?:by|as if|like|of|with|under|against|from|version of) (?:an?|the|your)?\s*$/i.test(before) || /\b(?:when(?:ever)?|if|after|while|each time) (?:you|a creature|another creature|someone) casts?\b[^,.]*$/i.test(before) ) continue;
      if ( found.some(entry => entry.key === spell) ) continue;
      const own = /^,?\s*\(([^)]*)\)/.exec(after)?.[1] ?? "";
      const cost = /\bno charges?\b/i.test(own) ? 0 : count(/(\d+|one|two|three) charges?\b/i.exec(own)?.[1]);
      const near = `${own} ${after.slice(0, 90)}`;
      const level = /\b(?:as an? |at |(?=\d))(\d)(?:st|nd|rd|th)[- ]level\b/i.exec(near)?.[1] ?? null;
      found.push({key: spell, cost, more: /\bor more\b|\bper (?:spell )?level\b/i.test(own), level: level ? Number(level) : null, dc: Number(/\bDC (\d+)\b/i.exec(own)?.[1]) || null});
    }
  }
  return found;
}

const activity = (name, type, sort, data) => ({_id: idOf(`${name}:${sort}`), type, name, sort, activation: {type: "special", value: null, condition: "", override: false},
  consumption: {scaling: {allowed: false, max: ""}, spellSlot: true, targets: []}, description: {chatFlavor: ""}, duration: {units: "inst", concentration: false, override: false},
  effects: [], range: {override: false, units: ""}, target: {template: {}, affects: {}, override: false, prompt: true}, uses: {spent: 0, max: "", recovery: []}, ...data});

/** A lasting use's duration in its words ("for 1 minute", "for up to 10 minutes"). */
function durationOf(text) {
  text = text.split(/(?<=\.)\s/).filter(sentence => !/\bimmune to\b|\bagain\b/i.test(sentence)).join(" ");
  const found = /\b(?:for|lasts?)(?: up to)? (\d+|one) (round|minute|hour|day)s?\b/i.exec(text);
  return found ? {value: String(count(found[1])), units: found[2].toLowerCase(), concentration: /\bconcentrat/i.test(text), override: false} : null;
}

/** An item's paragraphs with their heading (a property's name in bold italics), a list's points each their own. */
function paragraphsOf(html) {
  let heading = "";
  return [...html.matchAll(/<(p|li|h4)>(.*?)<\/\1>/gs)].map(([, tag, inner]) => {
    const own = /^\s*<strong><em>(.*?)<\/em><\/strong>/.exec(inner);
    if ( own ) heading = words(own[1]).replace(/[.:]\s*$/, "");
    return {heading, headed: Boolean(own), html: own ? inner.slice(own[0].length) : inner, list: tag === "li"};
  });
}

/** What an item's words let it do, as dnd5e activities. `rider`: a weapon's, whether a sentence is extra damage every hit deals. */
export function activitiesOf(item, {spells={}, pool=null, kind="", consumed=false, rider=null}={}) {
  const made = [];
  const all = words(item.html);
  const itemDc = Number(/\bsave DC (?:of )?(\d+)\b/i.exec(all)?.[1]) || null;
  const spellAttack = /\+(\d+) (?:bonus )?to hit with spell attacks\b|\bspell attack bonus (?:of )?\+(\d+)\b/i.exec(all);
  const add = (name, type, data) => {
    // One name per activity: dnd5e shows them side by side.
    const same = made.filter(entry => entry.name.replace(/ \d+$/, "") === name).length;
    made.push(activity(same ? `${name} ${same + 1}` : name, type, made.length + 1, data));
  };
  const spend = (cost, limit) => ({
    ...(cost && pool ? {consumption: {spellSlot: true, scaling: cost.more || cost.max ? {allowed: true, max: cost.max ? String(cost.max) : "@item.uses.value"} : {allowed: false, max: ""},
      targets: [{type: "itemUses", target: "", value: String(cost.value), scaling: cost.more || cost.max ? {mode: "amount", formula: "1"} : {mode: "", formula: ""}}]}}
      : consumed ? {consumption: {spellSlot: true, scaling: {allowed: false, max: ""}, targets: [{type: "itemUses", target: "", value: "1", scaling: {mode: "", formula: ""}}]}}
        : limit ? {uses: limit, consumption: {spellSlot: true, scaling: {allowed: false, max: ""}, targets: [{type: "activityUses", target: "", value: "1", scaling: {mode: "", formula: ""}}]}} : {})
  });
  const paragraphs = paragraphsOf(item.html);
  for ( const [index, paragraph] of paragraphs.entries() ) {
    if ( /^(?:Curse|Sentience|Personality|Destroying\b.*|Random Properties)$/i.test(paragraph.heading) ) continue;
    const name = paragraph.heading || item.name.replace(/[’]/g, "'");
    // The paragraph's uses: each from the sentence naming its cost to the next one that does.
    const sentences = paragraph.html.split(/(?<=[.!](?:<\/em>|<\/strong>)*)\s+(?=[A-Z<“"])/);
    const chunks = [{cost: null, html: []}];
    for ( const sentence of sentences ) {
      const said = words(sentence), use = USE.exec(said);
      if ( use && !USED_BY_OTHERS.test(said.slice(0, use.index + use[0].length)) && !/\buntil you use\b|\bif you (?:use|take)\b/i.test(said.slice(0, use.index + 4)) ) chunks.push({cost: costOf(use), html: [sentence]});
      else chunks.at(-1).html.push(sentence);
    }
    // What a use does can go on in the next paragraph, when that one starts no property and no use of its own.
    const next = paragraphs[index + 1];
    const whole = words(paragraph.html);
    for ( const chunk of chunks ) {
      const html = chunk.html.join(" ");
      let text = words(html);
      if ( !text ) continue;
      if ( chunk.cost && (chunk === chunks.at(-1)) && next && !next.headed && !next.list && !USE.test(words(next.html)) && SAVE.test(words(next.html)) && !SAVE.test(text) ) {
        text = `${text} ${words(next.html)}`;
        next.taken = true;
      }
      const cost = chargesSpent(text), limit = limitOf(whole) ?? (next && !next.headed ? limitOf(/^(?:Once|After|The)\b/.test(words(next.html)) ? words(next.html).split(/(?<=\.)\s/)[0] : "") : null);
      const activation = {type: chunk.cost ?? "special", value: (chunk.cost && (chunk.cost !== "reaction")) ? 1 : null, condition: "", override: false};
      const casts = castsOf(html, spells);
      for ( const cast of casts ) {
        const spell = spells[cast.key];
        const dc = cast.dc ?? (Number(/\bDC (\d+)\b/.exec(text)?.[1]) || itemDc);
        const paid = (cast.cost === 0) ? null : (cast.cost !== null) ? {value: cast.cost, ...(cast.more ? {more: true} : {})} : cost;
        const attack = Number(/\+(\d+) to hit\b|\battack bonus of \+(\d+)/i.exec(text)?.slice(1).find(Boolean) ?? spellAttack?.slice(1).find(Boolean)) || null;
        add(`Cast ${spell.name}`, "cast", {activation: chunk.cost ? activation : {...activation, type: "action", value: 1}, ...spend(paid, (cast.cost === 0) ? null : limit),
          spell: {uuid: spell.uuid, level: cast.level, properties: [], spellbook: true, challenge: {save: dc, attack, override: Boolean(dc || attack)}}});
      }
      if ( casts.length ) continue;
      const {target, range} = reach(text);
      const base = {activation, target, range, ...spend(cost, limit), ...(durationOf(text) ? {duration: durationOf(text)} : {})};
      const save = paragraph.taken && !chunk.cost ? null : saveOf(text);
      const rolled = new RegExp(String.raw`\bmake an? (ranged|melee)(?: spell| weapon)? attack\b[^.]*?(?:\+(\d+)|attack bonus of \+(\d+))`, "i").exec(text)
        ?? /\bmake an? (ranged|melee)(?: spell| weapon)? attack\b.*?\+(\d+) to hit\b/i.exec(text);
      if ( rolled && chunk.cost ) {
        const hit = [...text.slice(rolled.index).matchAll(FAIL_DAMAGE)].slice(0, 2).map(match => part(match[1], match[2]));
        add(name, "attack", {...base, attack: {ability: "none", bonus: rolled[2] ?? rolled[3], flat: true, critical: {}, type: {value: rolled[1].toLowerCase(), classification: "spell"}},
          damage: {includeBase: false, critical: {}, parts: hit}});
      } else if ( save ) {
        // A save its attack forces, or one a creature makes by itself, costs its user nothing.
        add(name, "save", {...base, ...save});
      } else if ( chunk.cost ) {
        const heal = /\bregains? (\d+d\d+(?: ?\+ ?\d+)?) hit points\b/i.exec(text) ?? /\bregains? (?:a number of )?hit points equal to (\d+d\d+(?: ?\+ ?\d+)?)\b/i.exec(text);
        if ( heal ) add(name, "heal", {...base, healing: {...dice(heal[1]), types: ["healing"]}});
        // Undoing another use ("use an action to return it to its normal form") is no use of its own.
        else if ( !(made.length && /\baction to (?:return|revert|end|dismiss|remove|deactivate|douse|extinguish|cause it to return)\b/i.test(text)) ) add(name, "utility", {...base, roll: {formula: "", name: "", prompt: false, visible: false}});
      }
    }
  }
  // Extra damage its attack deals only sometimes ("the first target you hit on each of your turns"): offered as it hits
  // (the converter reads that from the condition), its holder judging the rest. What another use's own hit deals is that use's.
  if ( rider ) for ( const paragraph of paragraphs ) {
    if ( /^(?:Curse|Sentience|Personality)$/i.test(paragraph.heading) ) continue;
    for ( const sentence of words(paragraph.html).split(/(?<=\.)\s/) ) {
      const found = new RegExp(String.raw`\b(?:takes?|deals?) (?:an )?(?:extra|additional) (\d+d\d+) (${DAMAGE}) damage\b`, "i").exec(sentence);
      if ( !found || !/\bhit|\battack/i.test(sentence.slice(0, found.index + 200)) || SAVE.test(sentence) || USE.test(sentence) || rider(sentence)
        || /^On (?:a hit|any other result)\b|\bstatistics\b/i.test(sentence) ) continue;
      if ( made.some(entry => entry.damage?.parts?.some(own => `${own.number}d${own.denomination}` === found[1])) ) continue;
      const turn = /\b(?:once (?:on each of your turns|per turn|each turn)|first (?:time|target|creature)[^.]{0,40}\b(?:each|your) (?:of your )?turns?|on each of your turns)\b/i.test(sentence);
      const type = found[2][0].toUpperCase() + found[2].slice(1).toLowerCase();
      add(`Extra ${type} Damage`, "damage", {damage: {critical: {allow: true}, parts: [part(found[1], found[2])]},
        ...spend(chargesSpent(sentence), null), activation: {type: "", value: null, condition: `${turn ? "Once per turn, when" : "When"} you hit with Attack`, override: false}});
    }
  }
  if ( consumed && !made.some(entry => entry.activation.type !== "special") && ["potion", "scroll"].includes(kind) ) {
    const heal = /\bregain (\d+d\d+(?: ?\+ ?\d+)?) hit points\b/i.exec(all);
    add((kind === "potion") ? "Drink" : "Read", heal ? "heal" : "utility", {activation: {type: "action", value: 1, condition: "", override: false}, ...spend(null, null),
      range: {units: "touch", override: false}, ...(durationOf(all) ? {duration: durationOf(all)} : {}), ...(heal ? {healing: {...dice(heal[1]), types: ["healing"]}} : {})});
  }
  return made;
}

/** What having the item gives, always: dnd5e effect changes read only from sentences with no condition but wearing or holding it. */
export function passiveChanges(html, {armor=false}={}) {
  const changes = [];
  const add = (key, mode, value) => { if ( !changes.some(entry => (entry.key === key) && (entry.value === value)) ) changes.push({key, mode, value, priority: null}); };
  const chosen = /\bchoose one of the following\b|\bdepends? on (?:where|which|how)\b/i.test(words(html));
  for ( const paragraph of paragraphsOf(html) ) {
    if ( /^(?:Curse|Sentience|Personality)$/i.test(paragraph.heading) || paragraph.list ) continue;
    // Benefits told under a choice (one option a day, how it is worn) are only the chosen one's.
    if ( chosen && paragraph.heading ) continue;
    // Once the paragraph has told of a use, a form or a time, what follows may only be so for as long as that lasts.
    let settled = true;
    for ( const sentence of words(paragraph.html).split(/(?<=\.)\s/) ) {
      const before = settled;
      if ( USE.test(sentence) || /\b(?:command word|transform|form|following|duration|for \d\w* (?:round|minute|hour|day)|beast|activate)/i.test(sentence) ) settled = false;
      const worn = /\b(?:while|when|as long as) (?:you(?:'re| are) )?(?:you )?(?:wear|hold|carry|wield|attuned|bear)/i.test(sentence);
      if ( !before && !worn ) continue;
      const said = sentence.replace(/\b(?:while|when|as long as) (?:you(?:'re| are) )?(?:you )?(?:wear(?:ing)?|hold(?:ing)?|carry(?:ing)?|wield(?:ing)?|attuned to|ha(?:ve|ving)|bear(?:ing)?) (?:this|the|it|these|either|both|your|a|an)\b[^,.]*?(?=,|\.|$| you (?:have|gain|can)\b)/gi, "");
      // Anything else that limits it (a time, a place, a choice, a trigger) leaves it to its words.
      if ( /\b(?:until|for \d\w*|for up to|you and|these|nonmagical|if|when(?:ever)?|while|during|unless|once|action|reaction|charges?|instead|choose|chosen|roll|next|against|made (?:with|to|while)|that rely|within|as long as|start|each|either|can't|creature|ally|allies|target)\b/i.test(said) ) continue;
      const resist = new RegExp(String.raw`\byou (?:have|gain|also have|also gain) (?:an? \+\d bonus to AC (?:and|as well as) )?resistance to ((?:(?:${DAMAGE})(?:, (?:and )?| and )?)+) damage\b`, "i").exec(said);
      for ( const type of resist?.[1].match(new RegExp(DAMAGE, "gi")) ?? [] ) add("system.traits.dr.value", 2, type.toLowerCase());
      const immune = new RegExp(String.raw`\byou (?:have immunity|are immune|'re immune|become immune) to (${DAMAGE}) damage\b`, "i").exec(said);
      if ( immune ) add("system.traits.di.value", 2, immune[1].toLowerCase());
      const ac = /\+(\d) bonus to (?:your )?(AC\b(?: and (?:all |your )?saving throws)?|(?:all |your )?saving throws)/i.exec(said);
      if ( ac && /^AC/i.test(ac[2]) && !armor ) add("system.attributes.ac.bonus", 2, `+${ac[1]}`);
      if ( ac && /saving throws/i.test(ac[2]) && !new RegExp(String.raw`\b(?:${ABILITY}) saving`, "i").test(said) ) add("system.bonuses.abilities.save", 2, `+${ac[1]}`);
      const score = new RegExp(String.raw`\byour (${ABILITY}) score is (\d+)\b`, "i").exec(sentence);
      if ( score ) add(`system.abilities.${ABILITIES[score[1].toLowerCase()]}.value`, 4, score[2]);
      const speed = /\b(?:have|gain) a (climb|swim|fly|burrow)(?:ing)? speed of (\d+) feet\b/i.exec(said) ?? /\b(?:have|gain) a (climb|swim|fly|burrow)(?:ing)? speed equal to your walking speed\b/i.exec(said);
      if ( speed ) add(`system.attributes.movement.${speed[1].toLowerCase()}`, 4, speed[2] ?? "@attributes.movement.walk");
      const walk = /\byour (?:walking )?speed (?:is increased|increases) by (\d+) feet\b/i.exec(said);
      if ( walk ) add("system.attributes.movement.walk", 2, walk[1]);
      const dark = /\b(?:have|gain) darkvision (?:out )?to a (?:range|distance) of (\d+) feet\b/i.exec(said) ?? /\bdarkvision with a range of (\d+) feet\b/i.exec(said);
      if ( dark ) add("system.attributes.senses.darkvision", 4, dark[1]);
    }
  }
  return changes;
}

const GENERATED = /^(?:(Resistance|Immunity|Vulnerability) to (\w+)|Movement Effect|Ghost Form)$/;
/**
 * A publisher's document (Books One and Two) without the passive effects its module's own tools made of any trait its text
 * names, whoever has it (a Chillspike's ice, "immunity to poison and psychic damage"): only one its words give its holder,
 * always, stays passive. The others stay on the document, giving nothing by themselves. In place.
 */
export function withOwnTraits(document) {
  const sentences = words(document.system?.description?.value ?? "").split(/(?<=\.)\s/);
  for ( const effect of document.effects ?? [] ) {
    const [made, trait, type] = GENERATED.exec(effect.name) ?? [];
    if ( !made || !effect.transfer ) continue;
    const said = {Resistance: "resistance", Immunity: "immun(?:e|ity)", Vulnerability: "vulnerab(?:le|ility)"}[trait];
    const own = said && new RegExp(String.raw`\byou(?:'re)?\b(?: (?!ignor)[^.\s]+){0,14}? ${said} to (?:[^.\s]+ ){0,4}?${type}\b`, "i");
    effect.transfer = Boolean(own) && sentences.some(sentence => own.test(sentence) && !USE.test(sentence)
      && !/\b(?:until|for (?:\d+|the duration|up to)|expend|ignores?|command word)\b/i.test(sentence));
  }
  return document;
}

const LIMITED_HIT = /\b(?:once|first|next|if|while|when(?:ever)? you (?:roll|expend|use|move|make an attack roll)|expend|until|critical|instead of|that (?:is|has)|choose|for (?:each|every|the duration)|per|only|already|advantage|missing|twice|two of the same|cursed|metal|wearing|lit|within \d+|cube|command word)\b/i;
/** The extra damage a sentence says every hit with its weapon deals ("it takes an extra 1d6 fire damage"), else null. */
function alwaysExtra(whole) {
  // What the weapon deals "instead of" its own damage is no condition on what follows.
  const sentence = whole.replace(/^[^;]*?\binstead of [^,;]*(?:, and|;(?: it also)?) /i, "It ");
  const found = [String.raw`\b(?:hits?|attacks?|struck)\b.*?\b(?:takes?|deals?|plus) (?:an )?(?:extra|additional) (\d+d\d+) (${DAMAGE}) damage\b`,
    String.raw`\b(?:which|weapon|(?:long|short|great)?sword|axe|it|bow|blade|hammer|dagger|spear|mace|flail) deals an (?:extra|additional) (\d+d\d+) (${DAMAGE}) damage\b(?=[^.]*\bhit)`]
    .map(source => new RegExp(source, "i").exec(sentence)).find(Boolean);
  if ( !found ) return null;
  const before = sentence.slice(0, found.index + found[0].length), after = /^[^,;.]*/.exec(sentence.slice(before.length))[0];
  // Whom it hits, when that is not just anyone ("to any celestial or fiend it hits"); and "On a hit" of the attack before it.
  const some = /\bto (?:an?|any|the) (?!(?:living |hostile )?(?:target|creature)s?\b)/i.test(after)
    || /\b(?:any|an?) (?!(?:living |hostile )?(?:target|creature|attack|arrow|bolt)\b)[\w-]+ hit\b/i.test(before) || /\bhit the creature\b/i.test(before);
  // "On a hit" is of the attack before it, unless the weapon itself is what deals it.
  const ofUse = /^On a hit\b/i.test(sentence) && !/^On a hit, this weapon\b/i.test(sentence);
  return (LIMITED_HIT.test(before) || LIMITED_HIT.test(after) || some || ofUse || /\b(?:unless|provided)\b/i.test(sentence)) ? null : found;
}

/** Changes a weapon's words make to its base: its bonus, its dice, its damage type, its properties, its extra damage. */
function weaponWords(text, system) {
  const bonus = /\+(\d) bonus to (?:the )?attack and damage rolls (?:made )?with (?:this|it|the|these|either|both)\b/i.exec(text)?.[1] ?? null;
  const base = structuredClone(system.damage?.base ?? {});
  const die = /\bdamage die (?:is|becomes) a d(\d+)\b/i.exec(text) ?? /\b(?:weapon|sword|blade|axe|bow|hammer|spear|dagger|it)'s damage die is (?:a )?(?:\d)?d(\d+)\b/i.exec(text);
  if ( die ) base.denomination = Number(die[1]);
  const other = new RegExp(String.raw`\bdeals (${DAMAGE}) damage,? instead of (?:its (?:normal|usual) )?(?:${DAMAGE}|damage)`, "i").exec(text);
  if ( other ) base.types = [other[1].toLowerCase()];
  const properties = new Set([...(system.properties ?? []), "mgc"]);
  const PROPERTY = {finesse: "fin", heavy: "hvy", light: "lgt", reach: "rch", thrown: "thr", versatile: "ver", "two-handed": "two"};
  const given = /\bhas the ([a-z, -]+?) propert(?:y|ies)\b/i.exec(text);
  if ( given ) for ( const [name, code] of Object.entries(PROPERTY) ) if ( new RegExp(`\\b${name}\\b`, "i").test(given[1]) ) properties.add(code);
  if ( /\badamantine\b/i.test(text) ) properties.add("ada");
  const extra = text.split(/(?<=\.)\s/).map(alwaysExtra).find(Boolean);
  return {bonus, base, properties: [...properties], extra: extra ? part(extra[1], extra[2]) : null};
}

/** The spells named in a text as links, so they open and the converter reads which they are. */
const linked = (html, spells) => html.replace(/<em>([^<]+)<\/em>(?=( spell)?)/g, (whole, name, _said, at) => {
  const spell = spells[nameKey(name)];
  return (spell && /\b(?:cast|spell)/i.test(html.slice(Math.max(0, at - 220), at + 120))) ? `@UUID[${spell.uuid}]{${name}}` : whole;
});

const WONDROUS = /\b(?:cloak|robe|boots|gloves|hat|cap|mask|helm|helmet|vest|tunic|mantle|garb|gauntlets|bracers?|slippers|shoes|scarf|belt|trousers|shirt|coat|gi|leggings|cape|gown|sandals|mitt?s|mittens|glasses|goggles|visor|cowl|hood)\b/i;

/**
 * An item read from the book, as dnd5e Items: one for each base weapon or armor its type line allows.
 * `gear`: dnd5e's base weapons and armor by base item; `spells`: `{name, uuid}` by nameKey; `images`: the folder its picture is served from.
 */
export function toDnd5e(item, {gear={}, spells={}, images="", book=""}={}) {
  const line = typeLine(item.type);
  const text = words(item.html);
  const bases = basesOf(line, gear), ammunition = ammunitionOf(line);
  const consumed = (["potion", "scroll"].includes(line.kind) || ammunition.length > 0);
  const pool = consumed ? {max: "1", recovery: []} : usesOf(text);
  const name = item.name.replace(/[’]/g, "'");
  const description = `<p><em>${item.type}</em></p>${linked(item.html, spells)}`;
  const shared = {
    description: {value: description, chat: ""}, identifier: slugify(name), rarity: line.rarity, attunement: line.attunement ? "required" : "", attuned: false,
    equipped: false, identified: true, quantity: 1, price: {value: 0, denomination: "gp"}, weight: {value: 0, units: "lb"},
    source: {custom: book, rules: "2014", revision: 1, license: "", book: "", page: String(item.page)},
    uses: pool ? {spent: 0, max: pool.max, recovery: pool.recovery, ...(consumed ? {autoDestroy: true} : {})} : {spent: 0, max: "", recovery: []}, properties: ["mgc"]
  };
  const build = (type, system, suffix="", first=[]) => {
    const label = suffix ? `${name} (${suffix})` : name;
    const changes = passiveChanges(item.html, {armor: line.kind === "armor"});
    const activities = [...first, ...activitiesOf(item, {spells, pool, kind: line.kind, consumed, rider: (line.kind === "weapon") ? alwaysExtra : null})];
    return {_id: idOf(`${book}:${label}`), name: label, type, img: item.image ? `${images}/${item.image}` : "icons/svg/item-bag.svg",
      system: {...structuredClone(shared), ...system, activities: Object.fromEntries(activities.map(entry => [entry._id, entry]))},
      effects: (changes.length && !consumed) ? [{_id: idOf(`${book}:${label}:effect`), name: label, img: "icons/svg/aura.svg", type: "base", system: {}, transfer: true, disabled: false, statuses: [],
        duration: {}, description: "", changes}] : [], flags: {}, folder: null, sort: 0, ownership: {default: 0}};
  };
  const strike = extra => [activity("Attack", "attack", 0, {activation: {type: "action", value: 1, condition: "", override: false},
    attack: {ability: "", bonus: "", flat: false, critical: {threshold: null}, type: {value: "", classification: ""}}, damage: {includeBase: true, critical: {bonus: ""}, parts: extra ? [extra] : []}})];
  if ( bases.length ) return bases.map(base => {
    const {system, type} = gear[base];
    const suffix = (bases.length > 1) ? gear[base].name.replace(/ Armor$/, "") : "";
    const kept = {type: structuredClone(system.type), weight: structuredClone(system.weight)};
    if ( type === "weapon" ) {
      const {bonus, base: damage, properties, extra} = weaponWords(text, system);
      return build("weapon", {...kept, range: structuredClone(system.range), mastery: system.mastery ?? "", ammunition: structuredClone(system.ammunition ?? {}), magicalBonus: bonus,
        damage: {base: damage, versatile: structuredClone(system.damage?.versatile ?? {})}, properties}, suffix, strike(extra));
    }
    const bonus = /\+(\d) bonus to (?:your )?AC\b/i.exec(text.split(/(?<=\.)\s/).find(sentence => /\+\d bonus to (?:your )?AC\b/i.test(sentence)
      && !/\b(?:until|for each|for every|if|reaction|action)\b/i.test(sentence)) ?? "")?.[1] ?? null;
    return build("equipment", {...kept, armor: {...structuredClone(system.armor), magicalBonus: bonus}, strength: system.strength ?? null,
      properties: [...new Set([...(system.properties ?? []), "mgc"])]}, suffix);
  });
  if ( ammunition.length ) return ammunition.map(subtype => {
    const {bonus, extra} = weaponWords(text, {});
    const names = {arrow: "Arrow", crossbowBolt: "Bolt", blowgunNeedle: "Needle", slingBullet: "Sling Bullet", firearmBullet: "Firearm Bullet"};
    return build("consumable", {type: {value: "ammo", subtype}, magicalBonus: bonus, damage: {base: extra ?? {}, replace: false}}, (ammunition.length > 1) ? names[subtype] : "");
  });
  if ( line.kind === "weapon" ) {
    // A weapon of its own kind: its damage as its words give it ("1d6 plus your Dexterity modifier").
    const own = new RegExp(String.raw`\b(\d+d\d+)(?: (${DAMAGE}) damage)?,? (?:plus|\+) your (Strength|Dexterity|Intelligence|Wisdom|Charisma) modifier`, "i").exec(text);
    const type = own?.[2] ?? new RegExp(String.raw`\b(${DAMAGE}) damage\b`, "i").exec(text)?.[1];
    const ranged = /\branged weapon\b/i.test(text), far = /\bnormal range of (\d+) feet and a long range of (\d+) feet\b/i.exec(text) ?? /\brange (?:of )?\(?(\d+)\/(\d+)/i.exec(text);
    const {bonus} = weaponWords(text, {});
    return [build("weapon", {type: {value: ranged ? "martialR" : "martialM", baseItem: ""}, magicalBonus: bonus, range: {value: far ? Number(far[1]) : null, long: far ? Number(far[2]) : null, reach: null, units: "ft"},
      damage: {base: own ? part(own[1], type ?? "bludgeoning") : {}, versatile: {}}, properties: ["mgc", ...(/\btwo-handed property\b/i.test(text) ? ["two"] : [])]}, "", own ? strike(null) : [])];
  }
  if ( ["potion", "scroll", "wand", "rod"].includes(line.kind) ) return [build("consumable", {type: {value: line.kind, subtype: ""}})];
  if ( line.kind === "staff" ) {
    // A staff can be wielded as a quarterstaff when its words say so.
    const {system} = gear.quarterstaff ?? {};
    if ( system && /\bquarterstaff\b/i.test(text) ) {
      const {bonus, base, properties, extra} = weaponWords(text, system);
      return [build("weapon", {type: structuredClone(system.type), range: structuredClone(system.range), weight: structuredClone(system.weight), magicalBonus: bonus, mastery: system.mastery ?? "",
        damage: {base, versatile: structuredClone(system.damage?.versatile ?? {})}, properties}, "", strike(extra))];
    }
    return [build("equipment", {type: {value: "trinket", baseItem: ""}})];
  }
  return [build("equipment", {type: {value: (line.kind === "ring") ? "ring" : WONDROUS.test(name) ? "clothing" : "trinket", baseItem: ""}, armor: {value: null}})];
}
