import {PASSIVE_READERS} from "./passive.mjs";
import {abilityOf, conditionsOf, damagePart, diceOf, durationOf, sentencesOf, W} from "./parse.mjs";
import {count} from "../saddlebag-to-dnd5e.mjs";

/**
 * Activated readers: what using it does, folded into the by-hand Action the clause belongs to. The clause's `outcome` is
 * its words after what the use costs ("become invisible for 1 minute. ..."); its cost, charges and limit are the Action's
 * and already checked. What is neither read nor named in `rest` must make a reader refuse.
 */

const any = source => new RegExp(source, "i");
const whole = (source, text) => any(`^(?:${source})$`).exec(text);
const feet = value => ({value: Number(value), unit: "ft"});
/** Sentences without their full stops. */
const saidIn = text => sentencesOf(text).map(sentence => sentence.replace(/\.$/, ""));

/** Words a rule needs. What has none of them only describes; anything else a reader leaves over makes it refuse. */
const RULES = any(String.raw`\d|\b(?:if|unless|until|while|when(?:ever)?|only|must|can|can't|cannot|may|might|damages?|sav(?:e|es|ing)|creatures?|targets?|all(?:y|ies)|enem(?:y|ies)|hostile|friendly|willing|(?:dis)?advantage|feet|foot|hit|spells?|cast|casts|casting|(?:a|its|your|their|can't take|no) reactions?|bonus|speed|lights?|attacks?|each|every|any|instead|except|provided|once|twice|first|last|choice|choose|chosen|command(?! (?:word|phrase))|immun\w+|resist\w*|vulnerab\w+|cure[ds]?|diseases?|half|double[ds]?|turns?|rounds?|minutes?|hours?|days?|dawn|lose|loses|sacrifice|spend|expend|charges?|check|proficien\w+|concentrat(?:e|es|ing|ion)|yourself|other|additional|extra|also|teleport\w*|summon\w*|transform\w*|forms?|state|size|humanoids?|undead|fiends?|objects?|terrain|obscure[ds]?|points?|space|destroy\w*|dying|die[sd]?|dead|corpses?|illusion\w*|ignore[sd]?|heal\w*|push\w*|pull\w*|knock\w*|dash|dodge|disengage|nearby|drift\w*|hide|hover\w*|swim\w*|climb\w*|wearing|holding|fly|flying|flown|move|moves|within|between|equal|total|no|not|never|isn't|doesn't|${W.CONDITION}|${W.DAMAGE}(?= damage)`
  // Who is spared, when it may be used, what ends it, and what becomes of its user.
  + String.raw`|${W.CREATURE}|(?:un)?affected|automatic\w*|ends?|ended|ending|expires?|burns?|follow(?:s|ing)?|a?sleep|blind|deaf|exhaust\w*|tired|has to|have to|needs?|requires?|works?|functions?`
  + String.raw`|sun(?:rise|set|light|down|up)|(?:moon|star|day)light|(?:mid|to)?night(?:time|fall)?|daytime|midday|noon|dusk|darkness|underwater|indoors|outdoors|horseback|(?:short|long) rest|behind|beside|both|second|another|anyone|everyone|others|foes?|companions?|familiar|steed|mount)\b`);
/** Words that only describe. A place or time before what is done ("at the shore, blow the horn") is when it may be. */
const scenery = text => !RULES.test(text) && !/(?:^|[.] )(?:at|in|on|under|below|above|near|by|during|after|before|from|inside|outside|amid|among)\b[^,.]*, /i.test(text);
const AFTER = "(?:(?:When|If|Once) you do(?: so)?, |Then, |In doing so, |On impact, )?";
const bare = text => text.replace(any(`^${AFTER}`), "");

const LAST_CHARGE = String.raw`If you expend the (?:[\w']+ )?last charge, roll a d20`;
/**
 * What a sentence no reader read leaves: the sentence itself when it only describes, or is only of the item or of objects
 * (its last charge, being used up, how often it is used, what burns), null when it may change what was read.
 */
function leftover(sentence) {
  if ( scenery(sentence) ) return sentence;
  const aside = [LAST_CHARGE,
    String.raw`The [\w' ]+ is (?:then )?(?:destroyed|consumed|used up)(?: (?:afterwards?|in the process|by this use))?`,
    String.raw`(?:The|This) [\w' ]+ (?:ignites|sets fire to) (?:any )?(?:flammable|unattended) objects[^.]{0,60}(?:worn or carried|carried or worn)`];
  // Used up for a time: its by-hand note.
  return (aside.some(source => whole(source, sentence)) || whole(String.raw`(?:This (?:property|ability|effect)|The [\w' ]{1,40}|Once [^,.]{1,60}, (?:it|this (?:property|ability|effect))) can't be used (?:again |in this way )*(?:for|until) [^,.]{1,60}`, sentence)) ? sentence : null;
}
/** Whether a sentence narrows or ends what its use does: never merely noted. */
const NARROWS = /\b(?:only|unless|provided|instead|except|must|no effect|fails?|while(?! (?:you(?:'re| are) )?(?:hidden|invisible)\b)|ha(?:s|ve|d) to|needs?|requires?|works?|functions?)\b|^(?:The|That|This|These|Both|Each|Either|Your)(?: [\w']+)? (?:spaces?|destinations?|effects?|benefits?|property|ability|use|magic)\b(?! can't be used)|^(?:This|It) (?:is|costs?)\b|\byou can't (?:teleport|use)\b|\b(?:ends?|vanish(?:es)?|stops?)\b[^.]*\b(?:if|when|as soon as)\b/i;
/** The `rest` of a reading from the sentences it left, or null when one may change it. */
function restOf(sentences) {
  // What rolling for its last charge does is the item's.
  const left = sentences.map((sentence, index) => ((/^On a (?:1|20), /.test(sentence) && sentences.slice(0, index).some(before => whole(LAST_CHARGE, before))) ? sentence : leftover(sentence)));
  if ( left.includes(null) ) return null;
  return left.length ? {rest: `${left.join(". ")}.`} : {};
}

/* -------------------------------------------- */
/*  Who and where                               */
/* -------------------------------------------- */

const SEEN = "(?: (?:that )?you can see)", SEEN_BY_USER = {equals: {path: "seenBySource", value: true}};
const FAR = String.raw`(?: (?:that(?:'s| is) )?(?:within|up to) (\d+) feet(?: (?:of|away from|from) you| away)?)`;
const CHOICE = "(?: of your choice)";
const NOT_YOU = String.raw`(?:,? \(?(?:other than|except(?: for)?|excluding) you(?:rself)?\)?,?)`;
/** Takes one phrase out of a text: `{found, left}`, or null when it isn't there. */
const taken = (source, text) => { const found = any(source).exec(text); return found && {found, left: `${text.slice(0, found.index)} ${text.slice(found.index + found[0].length)}`.trim()}; };

/** Whether anything follows a creature or a point in its sentence, and so may narrow it ("wielding a sword", "and one beside it"); "with this spear" doesn't. */
const narrowedBy = (text, {found}) => !/^(?:,? with (?:it|(?:the|this|your)(?: (?!(?:on|in|and|or|that)\b)[\w'-]+){1,3}))?,?\s*(?:$|[.])/i.test(text.slice(found.index + found[0].length));
/** "touch a willing creature", "a creature you can see within 60 feet of you", "up to three creatures of your choice within 30 feet of you", as `{keys, left}`. */
function takeCreature(text) {
  const COUNT = String.raw`(?:an?|one|up to (\w+))(?: different)?`, KIND = String.raw`(willing |friendly )?(?:(tiny|small|medium|large|huge) or smaller )?(?:creature|target)s?(?!['\\w])`;
  const TOUCH = String.raw`\btouch(?:ing)? ${COUNT} ${KIND}${CHOICE}?(${NOT_YOU})?`;
  const own = taken(TOUCH, text) ?? taken(String.raw`\b(?:(?:at|on|against|toward|choose|target) )?${COUNT} ${KIND}(${NOT_YOU})?${CHOICE}? (?:that )?(?:you touch|you can touch|within (?:your )?reach)`, text);
  const near = own ? null : taken(String.raw`\b(?:(?:at|on|to|against|toward|choose|target) )?${COUNT} ${KIND}(${NOT_YOU})?${CHOICE}?${SEEN}?${CHOICE}?${FAR}${SEEN}?${CHOICE}?`, text);
  const hit = own ?? near;
  if ( !hit || narrowedBy(text, hit) ) return null;
  const [, most, willing, size, notYou, range] = hit.found;
  const targets = most ? count(most) : 1;
  if ( !(targets >= 1) ) return null;
  const seen = any(`${SEEN}\\b`).test(hit.found[0]);
  return {left: hit.left, keys: {range: own ? {type: "touch", distance: feet(5)} : {type: "ranged", normal: feet(range)},
    targeting: {type: (targets > 1) ? "multiple" : "single", required: true, count: targets, ...((targets > 1) ? {refinementPolicy: {minSelections: 1}} : {}),
      ...(willing ? {notHostile: true} : {}), ...(size ? {maxSize: size.toLowerCase()} : {}), ...(notYou ? {notSelf: true} : {}), ...(seen ? {eligible: structuredClone(SEEN_BY_USER)} : {})}}};
}

/** "a point on the ground you can see within 60 feet of you" as its feet. */
function takePoint(text) {
  const hit = taken(String.raw`\b(?:(?:at|to|on|onto|toward|choose|choosing|target) )?(?:a|any) (?:point|spot|place)(?: or (?:object|creature|target))?(?: on the ground)?${CHOICE}?${SEEN}?(?: on the ground)?${FAR}${SEEN}?`, text);
  return hit && !narrowedBy(text, hit) && {feet: hit.found[1], left: hit.left};
}

const FROM_YOU = String.raw`(?:,? (?:(?:that )?(?:extend|originat|start)(?:s|ing) from you|in front of you|from you))?(?: in a direction (?:you choose|of your choice))?`;
const POINT = "(?:that point|the point(?: of impact| you chose)?|(?=an? point\\b))";
/** An area's shape and size: "a 30-foot cone", "a line of wind 60 feet long and 5 feet wide", "a 20-foot-radius sphere centered on that point". */
function takeArea(text) {
  const IN = "(?:\\b(?:in|into|within|to form|as) )?\\ban? ";
  const cone = taken(String.raw`${IN}(\d+)-foot(?:-long)? cone${FROM_YOU}`, text);
  if ( cone ) return {left: cone.left, area: {shape: "cone", size: feet(cone.found[1])}};
  for ( const [source, long, wide] of [
    [String.raw`${IN}line(?: of [a-z ]{1,25}?)?(?:,? that(?:'s| is))? (\d+) feet long and (\d+) feet wide${FROM_YOU}`, 1, 2],
    [String.raw`${IN}line(?: of [a-z ]{1,25}?)?(?:,? that(?:'s| is))? (\d+) feet wide and (\d+) feet long${FROM_YOU}`, 2, 1],
    [String.raw`${IN}(\d+)-foot(?:-long)? line(?: of [a-z ]{1,25}?)? that(?:'s| is) (\d+) feet wide${FROM_YOU}`, 1, 2],
    [String.raw`${IN}(\d+)-foot(?:-long)?,? (?:and )?(\d+)-foot-wide line${FROM_YOU}`, 1, 2],
    [String.raw`${IN}(\d+)-foot-wide,? (?:and )?(\d+)-foot-long line${FROM_YOU}`, 2, 1]] ) {
    const line = taken(source, text);
    if ( line ) return {left: line.left, area: {shape: "line", size: feet(line.found[long]), width: feet(line.found[wide])}};
  }
  // "The line is 5 feet wide and 30 feet long", in a sentence of its own.
  const told = taken(String.raw`(?:^|\. )The line is (\d+) feet (wide|long) and (\d+) feet (?!\2)(?:wide|long)${FROM_YOU}`, text);
  if ( told ) {
    const [long, wide] = /^long$/i.test(told.found[2]) ? [1, 3] : [3, 1];
    return {left: told.left, area: {shape: "line", size: feet(told.found[long]), width: feet(told.found[wide])}};
  }
  const cube = taken(String.raw`${IN}(\d+)-foot cube(?: of [a-z ]{1,30}?)?,? centered on ${POINT}`, text);
  if ( cube ) return {left: cube.left, placed: true, area: {shape: "cube", size: feet(cube.found[1])}};
  const round = taken(String.raw`${IN}(\d+)-foot[- ]radius(?: sphere| circle|,? (\d+)-foot-(?:high|tall) cylinder)?(?: of [a-z ]{1,30}?)?,? (?:(centered on|around) (?:you|yourself)|centered on ${POINT})`, text);
  if ( !round ) return null;
  const [, size, height, around] = round.found;
  // A Cylinder around its user is no Emanation: it has a height of its own.
  if ( around && height ) return null;
  return {left: round.left, placed: !around, area: {shape: around ? "emanation" : "radial", size: feet(size), ...(height ? {height: feet(height)} : {})}};
}

const AREA = "(?:area(?: of effect)?|cone|line|sphere|radius|cube|cylinder|circle|blast|wave|cloud)";
const SIZES = ["tiny", "small", "medium", "large", "huge"];
/**
 * Whom a use reaches, as an Action's `{range, targeting, area?}`: `subject` ("each creature in the cone", "that creature")
 * read with the sentences before it, `lead`, which may say no more than where. Null when either says anything else.
 */
function reached(lead, subject, charges) {
  // The charges a use spends are its Action's already.
  let left = (charges && !charges.max && !charges.more) ? lead.replace(any(String.raw`\bexpend(?:ing)? (?:${charges.value}|${(charges.value === 1) ? "one|a" : charges.value}) (?:of (?:its|the [\w' ]{1,30}?|your) )?charges?\b(?: to)?`), "") : lead;
  const clean = text => scenery(text);
  if ( whole(`(?:the|that) (?:creature|target)|it`, subject) || whole("(?:each|the) (?:affected )?targets?|each of them", subject) ) {
    const one = takeCreature(left);
    const several = one?.keys.targeting.type === "multiple";
    return (one && clean(one.left) && (several === /^each|targets$/i.test(subject))) ? one.keys : null;
  }
  if ( /^(?:an?|one|up to \w+) /i.test(subject) ) {
    const one = takeCreature(subject);
    return (one && !one.left && clean(left)) ? one.keys : null;
  }
  const [, other, size, tail] = whole(String.raw`(?:(?:each|every|any|all) )?(other )?(?:(tiny|small|medium|large|huge) or smaller )?(?:creatures?|targets?)\b(.*)`, subject) ?? [];
  if ( tail == null ) return null;
  let where = tail, seen = false, hears = false, choice = false, notYou = Boolean(other);
  for ( const [source, mark] of [[`${CHOICE}\\b`, () => { choice = true; }], [`${NOT_YOU}`, () => { notYou = true; }], [`${SEEN}\\b`, () => { seen = true; }],
    [" (?:that|who) can hear (?:you|it|the [\\w']+)\\b", () => { hears = true; }]] ) {
    const hit = taken(source, where);
    if ( hit ) { mark(); where = ` ${hit.left}`; }
  }
  where = where.replace(/\s+/g, " ").trim();
  const around = whole(String.raw`(?:that (?:is|are) )?within (\d+) feet of (you|it|${POINT})`, where);
  let found = null;
  if ( around ) found = (around[2].toLowerCase() === "you") ? {area: {shape: "emanation", size: feet(around[1])}} : {placed: true, area: {shape: "radial", size: feet(around[1])}};
  else if ( whole(`(?:caught |standing )?(?:with)?in (?:the|that|this|its) ${AREA}(?:'s area)?`, where) ) { found = takeArea(left); left = found?.left; }
  else { found = takeArea(where); if ( found?.left ) return null; }
  if ( !found ) return null;
  let range = {type: "self"};
  if ( found.placed ) {
    const point = takePoint(left);
    // shortcut: a placed area can't leave its user out; upgrade when its targeting can.
    if ( !point || notYou ) return null;
    left = point.left;
    range = {type: "ranged", normal: feet(point.feet)};
  } else if ( (found.area.shape === "emanation") && !around && !notYou && !choice ) return null; // "In the area" around you is you too.
  if ( !clean(left) ) return null;
  const limits = [...(size ? [{oneOf: {path: "size", values: SIZES.slice(0, SIZES.indexOf(size.toLowerCase()) + 1)}}] : []), ...(seen ? [structuredClone(SEEN_BY_USER)] : []), ...(hears ? [{missingCondition: "deafened"}] : [])];
  return {range, targeting: {type: "area", ...(choice ? {refinementPolicy: {requiresSelection: true}} : {}), ...(limits.length ? {eligible: (limits.length > 1) ? {all: limits} : limits[0]} : {})}, area: found.area};
}

/* -------------------------------------------- */
/*  What happens to it                          */
/* -------------------------------------------- */

const modifier = (domains, value) => ({type: "Modifier", data: {domains, modifierType: "untyped", value}});
const WHO = "(?:an?|the|that|each|an affected|any affected|the affected) (?:creature|target)|it";
/** What hampers a creature: "its speed is halved", "has disadvantage on attack rolls", "can't take reactions". */
function hampered(text) {
  const slowed = /^(?:has )?(?:its|the (?:creature|target)'s|a (?:creature|target)'s) speed (?:is )?(?:(halved)|reduced by (\d+) feet|(?:reduced to|becomes) (0))$/i.exec(text);
  if ( slowed ) return slowed[2] ? modifier(["resources.movement.max", "speed"], -Number(slowed[2])) : modifier(["speed.multiplier"], slowed[1] ? 0.5 : 0);
  const rolls = /^(?:has|have|makes?) disadvantage on (attack rolls|ability checks|saving throws|attack rolls and ability checks)$/i.exec(text)?.[1].toLowerCase();
  if ( rolls ) return {type: "RollMode", data: {domains: {"attack rolls": ["attack"], "ability checks": ["check"], "saving throws": ["save"]}[rolls] ?? ["attack", "check"], mode: "disadvantage"}};
  return /^can't (?:take|use) reactions$/i.test(text) ? {type: "ResourceCap", data: {resources: ["reaction"], maximum: 0}} : null;
}

/** Conditions one phrase may give for a while; a grapple needs its escape and Exhaustion its levels. */
const HOLDABLE = text => { const ids = / or /i.test(text) ? null : conditionsOf(text); return (ids && !ids.some(id => ["grappled", "exhaustion", "invisible", "poison"].includes(id))) ? ids : null; };
/**
 * What befalls a creature, "takes 2d6 fire damage and is pushed 10 feet away from you", as an outcome's `{damage, push,
 * effects}`; null when any of it isn't read, or lasts unsaid. A duration serves what stands before it without one.
 * `on`: "failure" beside a save.
 */
function befalls(text, context, {on=null}={}) {
  const damage = [], rows = [], waiting = [];
  let push = null, left = text;
  const LAST = `(?: (${W.DURATION}))?`, END = "(?=$|,| and | plus )";
  const lasts = (row, said) => {
    if ( said ) for ( const entry of [...waiting.splice(0), row] ) entry.duration = durationOf(said);
    else waiting.push(row);
    rows.push(row);
  };
  while ( left ) {
    const next = source => { const found = any(`^(?:${source})${END}`).exec(left); if ( found ) left = left.slice(found[0].length); return found; };
    let found;
    if ( (found = next(`(?:(?:takes?|suffers?|deals?) )?(${W.DICE}|\\d+) (${W.DAMAGE}) damage`)) ) damage.push([found[1], found[2]]);
    else if ( (found = next(String.raw`(?:(?:is|be|are) )?(?:pushed|knocked|flung|blown|(pulled)) (?:back )?(?:up to )?(\d+) feet (?:straight |directly )?(away from|toward) you`)) ) {
      if ( push || (Boolean(found[1]) !== /^toward$/i.test(found[3])) ) return null;
      push = {distance: Number(found[2]), ...(found[1] ? {toward: true} : {})};
    } else if ( next("(?:(?:is |be |are )?knocked |falls? |fall )prone") ) rows.push({type: "condition", conditionId: "prone"});
    else if ( (found = next(`(?:(?:is|be|are|becomes?) )?(${W.CONDITIONS})(?: (?:of|by) you)?${LAST}(,? or until it takes (?:any )?damage)?`)) ) {
      if ( found[3] && !found[2] ) return null;
      const ids = HOLDABLE(found[1]);
      if ( !ids ) return null;
      ids.forEach((conditionId, index) => { if ( conditionId === "prone" ) rows.push({type: "condition", conditionId}); else lasts({type: "condition", conditionId, ...(found[3] ? {metadata: {endsWhen: ["damaged"]}} : {})}, (index === ids.length - 1) ? found[2] : null); });
      // "Stunned and prone for 1 minute": the last one lasts for none of them.
      if ( found[2] && (ids.at(-1) === "prone") ) return null;
    } else if ( (found = next(`((?:has |have |makes? |its |the \\w+'s |a \\w+'s |can't )[^,.]+?)${LAST}`)) ) {
      const rule = hampered(found[1]);
      if ( !rule ) return null;
      lasts({type: "effect", name: context.name, ...(context.img ? {img: context.img} : {}), ruleElements: context.rules([rule], "hampered")}, found[2]);
    } else return null;
    left = left.replace(/^(?:, and |, | and | plus )(?:(?:the|that) (?:creature|target) (?=\w)|it )?/i, "");
  }
  if ( waiting.length ) return null;
  return {...(damage.length ? {damage: damage.map(([dice, type], index) => damagePart(dice, type, {id: `damage-${index + 1}`}))} : {}), ...(push ? {push} : {}),
    ...(rows.length ? {effects: rows.map((row, index) => ({id: `effect-${index + 1}`, ...row, ...(on ? {saveOutcomePolicy: on} : {})}))} : {})};
}

/* -------------------------------------------- */

const SAVE = `an? (?:DC (\\d+) (${W.ABILITY}) saving throw|(${W.ABILITY}) saving throw (?:\\(DC (\\d+)\\)|(against your spell save DC)))`;
const SPELL_DC = {type: "add", terms: [{type: "constant", value: 8}, {type: "proficiency-bonus"}, {type: "spellcasting-modifier"}]};
const HALF = `half (?:as much(?: (?:${W.DAMAGE} )?damage)?|(?:the|that) damage|damage)`;
const SUCCEEDED = "on a success(?:ful (?:save|one|saving throw))?";
const FAILED = "on a fail(?:ure|ed (?:save|one|saving throw))";
const REPEAT = String.raw`(?:${WHO}) can (?:repeat|make) the (?:saving throw|save)(?: again)? at the (start|end) of each of its turns, ending the (?:effect|condition)(?:s)?(?: on itself)? on a success(?:ful save)?`;
const UNHARMED = String.raw`(?:,? (?:and|but) (?:its speed is unaffected|(?:isn't|is not|doesn't|suffers no) (?:pushed|pulled|moved|affected|knocked prone|fall prone|${W.CONDITIONS}|(?:other|further|additional) effects?)(?: or (?:pushed|knocked prone|${W.CONDITIONS}))?))`;

/**
 * A saving throw and what failing it does, from a text's sentences: `{subject, lead, save, outcome, more}` (`more`: the sentences
 * after it nothing of it is in), or null. "Each creature in the area must make a DC 15 Dexterity saving throw, taking 6d6 fire
 * damage on a failed save, or half as much damage on a successful one."
 */
function savedAgainst(sentences, context) {
  const asks = sentences.findIndex(sentence => any(SAVE).test(sentence));
  if ( asks < 0 ) return null;
  // "..., as thorns spring from the ground" only shows it.
  const shown = text => text.replace(/,? as (?:an?|the|it's|its) [^.]*$/i, said => (scenery(said) ? "" : said));
  const sentence = shown(bare(sentences[asks]));
  const must = whole(`(.+?) (?:must(?: immediately)?|is forced to|are forced to) (?:make|succeed on) ${SAVE}(.*)`, sentence);
  const force = must ? null : whole(`(?:(.+), )?forc(?:e|ing) (.+?) to (?:make|succeed on) ${SAVE}(.*)`, sentence);
  if ( !must && !force ) return null;
  const [subject, dc, fixed, spell, written, own, tail] = must ? must.slice(1) : force.slice(2);
  // What it summons only to do this is the save itself ("summon a bolt of lightning"): a creature's words refuse.
  const lead = [...sentences.slice(0, asks), ...(force?.[1] ? [force[1]] : [])].map(bare).join(". ").replace(/\bsummon(?:s|ing)?\b/gi, "call");
  const save = {ability: abilityOf(fixed ?? spell), dc: own ? {valueExpression: structuredClone(SPELL_DC)} : {value: Number(dc ?? written)}};
  const failures = [];
  let half = false, repeat = null, index = asks + 1;
  const taking = whole(`,? taking (.+) ${FAILED}(?:,? (?:or|and) (${HALF}) ${SUCCEEDED})?`, tail);
  const or = whole(" or (.+)", tail);
  if ( taking ) { failures.push(`takes ${taking[1]}`); half = Boolean(taking[2]); }
  else if ( or ) failures.push(or[1]);
  else if ( tail ) return null;
  for ( ; index < sentences.length; index++ ) {
    const said = shown(sentences[index]);
    let found;
    if ( (found = whole(`${FAILED}, (?:(?:${WHO}) |it's )?(.+?)(?:,? or (${HALF}) ${SUCCEEDED})?`, said) ?? whole(`(?:${WHO}) (takes .+) ${FAILED}(?:,? or (?:takes )?(${HALF}) ${SUCCEEDED})?`, said)) ) {
      if ( failures.length || half ) return null;
      failures.push(found[1]);
      half = Boolean(found[2]);
    } else if ( (found = whole(`${SUCCEEDED}, (?:(?:${WHO}) )?(?:(?:only )?takes? (?:only )?(${HALF})(?: only)?${UNHARMED}?|(?:is unaffected|suffers no (?:effects?|ill effects?)|nothing happens|there is no effect))`, said)) ) {
      if ( half && !found[1] ) return null;
      half ||= Boolean(found[1]);
    } else if ( !repeat && (found = whole(REPEAT, said)) ) repeat = (found[1].toLowerCase() === "end") ? "turnEnd" : "turnStart";
    else break;
  }
  if ( failures.length !== 1 ) return null;
  const outcome = befalls(failures[0], context, {on: "failure"});
  if ( !outcome || (half && !outcome.damage) ) return null;
  for ( const part of outcome.damage ?? [] ) part.saveOutcomePolicy = {success: half ? "half" : "none", failure: "full"};
  if ( repeat ) {
    const held = (outcome.effects ?? []).filter(row => row.duration);
    // Repeated on its own turns only while it lasts beyond the next one.
    if ( !held.length || held.some(row => row.duration.expiry) ) return null;
    for ( const row of held ) row.repeatSave = repeat;
  }
  return {subject, lead, save, outcome, more: sentences.slice(index)};
}

/** A saving throw of one creature, several or an area, against damage, conditions, a push or being slowed. */
const savingThrow = {
  id: "saving-throw",
  read(clause, context) {
    const found = savedAgainst(saidIn(clause.outcome), context);
    const where = found && reached(found.lead, found.subject, clause.charges), rest = found && restOf(found.more);
    return (where && rest) ? {...rest, outcome: {...where, save: found.save, ...found.outcome}} : null;
  }
};

/** "Make a ranged spell attack against a creature within 60 feet of you, using an attack bonus of +7. On a hit, the target takes 2d6 cold damage." */
const itemAttack = {
  id: "item-attack",
  read(clause, context) {
    const sentences = saidIn(clause.outcome).map(bare), at = sentences.findIndex(sentence => /^(?:you )?make a (?:ranged|melee) spell attack\b/i.test(sentence));
    const BONUS = String.raw`(?:,? (?:(?:using|with) an? (?:attack )?bonus of \+(\d+)|with an? \+(\d+) (?:bonus )?to hit|(using your spell attack (?:bonus|modifier))))`;
    const said = (at >= 0) && whole(String.raw`(?:you )?make a (ranged|melee) spell attack(?: roll)?(?: (?:with|using) (?:it|(?:the|this) [\w']+))?(?: against (.+?))?${BONUS}?`, sentences[at]);
    const hit = said && whole(`On a hit, (?:(?:the|that) (?:creature|target) |it |the [\\w']+ (?=deals ))(.+)`, sentences[at + 1] ?? "");
    const outcome = hit && befalls(hit[1], context), rest = outcome && restOf(sentences.slice(at + 2));
    const where = rest && reached(sentences.slice(0, at).join(". "), said[2] ?? "the target", clause.charges);
    const bonus = said?.[3] ?? said?.[4];
    if ( !where?.targeting || (where.targeting.type !== "single") || !outcome.damage ) return null;
    const type = said[1].toLowerCase(), range = (type === "melee") ? {type: "reach", distance: where.range.normal ?? where.range.distance} : where.range;
    return {...rest, outcome: {...where, range, attack: {type, statistic: "spell", defenseKey: "ac", proficient: true, ...(bonus ? {fixedBonus: Number(bonus)} : {})}, ...outcome}};
  }
};

/** "regain 2d4 + 2 hit points", "touch a creature. It regains ...", "grant a creature you can see within 30 feet of you 10 temporary hit points". */
const healing = {
  id: "healing",
  read(clause) {
    const sentences = saidIn(clause.outcome).map(bare), at = sentences.findIndex(sentence => /\bhit points\b/i.test(sentence));
    if ( (at < 0) || (at > 1) ) return null;
    const [, main, cured] = whole("(.+?)(?:,? and (is (?:also )?cured of [^.]+))?", sentences[at]);
    const text = [...sentences.slice(0, at), main].join(". ");
    const heal = taken(String.raw`(?:(?:,? causing|\band|\bto|^|\. ?) ?(?:(you|(?:that|the) (?:creature|target)|it) )?(?:to )?(?:regains?|gains?|restores?|recovers?) )?\b(${W.DICE}|\d+) (temporary )?hit points(?: to (?:it|(?:that|the) (?:creature|target)))?`, text);
    const others = heal && restOf(sentences.slice(at + 1));
    if ( !others ) return null;
    // What else it cures is by hand.
    const rest = (cured || others.rest) ? {rest: [cured && `The creature ${cured}.`, others.rest].filter(Boolean).join(" ")} : {};
    const [said, who, dice, temporary] = heal.found;
    const creature = takeCreature(heal.left), toOther = / to (?:it|(?:that|the) (?:creature|target))$/i.test(said);
    // "... to your steed" is someone no reader reads.
    const after = text.slice(heal.found.index + said.length);
    if ( !/^\s*(?:$|[.,])/.test(after) && !(creature && /^ to (?:an?|one|up to) /i.test(after)) ) return null;
    const self = !creature && !toOther && (/^you$/i.test(who ?? "") || (!who && (heal.found.index === 0)));
    // Its user healed beside a creature it does something else to, or nobody said.
    if ( creature ? (/^you$/i.test(who ?? "") || (!who && !/\b(?:grant|give|restore|to (?:it|that|the) )/i.test(`${text.slice(0, heal.found.index)} ${said}`))) : !self ) return null;
    if ( !scenery((creature?.left ?? heal.left).replace(/^(?:grant|give|restore)\b/i, "").trim()) ) return null;
    return {...rest, outcome: {...(creature?.keys ?? {range: {type: "self"}, targeting: {type: "self"}}),
      healing: [{id: "healing-1", expression: diceOf(dice), healingType: temporary ? "temporary" : "healing"}]}};
  }
};

/** "end one effect on yourself causing you to be charmed or frightened", "end the poisoned condition on a creature you touch". */
const endConditions = {
  id: "end-conditions",
  read(clause) {
    const [first, ...more] = saidIn(clause.outcome), rest = restOf(more);
    const effects = whole(String.raw`end (one|any|all|every|each) effects? on (yourself|.+?)(?: that (?:is|are))? (?:causing|making|that causes?) (?:you|it|(?:that|the) (?:creature|target)) to be(?:come)? (${W.CONDITIONS})`, first);
    const named = effects ? null : whole(`end the (${W.CONDITIONS}) conditions? on (yourself|.+)`, first);
    const conditions = conditionsOf(effects?.[3] ?? named?.[1] ?? "");
    const on = effects?.[2] ?? named?.[2];
    const where = !on ? null : /^yourself$/i.test(on) ? {range: {type: "self"}, targeting: {type: "self"}} : reached("", on, null);
    if ( !rest || !conditions || !where || conditions.includes("exhaustion") ) return null;
    if ( effects && !/^one$/i.test(effects[1]) ) return {...rest, outcome: {...where, ends: {statuses: conditions}}};
    if ( named && !/ or /i.test(named[1]) ) return {...rest, outcome: {...where, ends: {statuses: conditions}}};
    const rows = conditions.map((conditionId, index) => ({id: `effect-${index + 1}`, type: "condition", conditionId, levels: -1}));
    if ( rows.length === 1 ) return {...rest, outcome: {...where, effects: rows}};
    // One of them, its user's choice, as Lesser Restoration's.
    const option = index => `effect-option-${index + 1}`;
    return {...rest, outcome: {...where, effects: rows, configuration: [{id: "effect-choice", type: "option", label: "Condition", required: true,
      options: conditions.map((id, index) => ({id: option(index), label: `${id[0].toUpperCase()}${id.slice(1)}`, value: option(index)})),
      effects: [{type: "keepEffect", effectIds: rows.map(row => row.id), keep: Object.fromEntries(rows.map((row, index) => [option(index), [row.id]]))}]}]}};
  }
};

/** "teleport up to 30 feet to an unoccupied space (that) you can see (within 30 feet of you)", with what it wears and carries. */
const teleport = {
  id: "teleport",
  read(clause) {
    const [first, ...more] = saidIn(clause.outcome), rest = more.some(sentence => NARROWS.test(sentence)) ? null : more.length ? {rest: `${more.join(". ")}.`} : {};
    const WITH = String.raw`(?:,? (?:along )?with (?:any(?:thing| equipment)|everything|the equipment) you(?:'re| are) (?:wearing (?:or|and) carrying|carrying (?:or|and) wearing),?)?`;
    const found = whole(String.raw`(?:magically |instantly |immediately )?teleport(?: yourself)?${WITH}(?: up to (\d+) feet(?: away)?)?${WITH} (?:to|into) an unoccupied space(?:(?: that)? you can see(?: (?:that(?:'s| is) )?within (\d+) feet(?: of you)?)?| within (\d+) feet(?: of you)?(?: that)? you can see)`, first);
    const near = found?.[2] ?? found?.[3], distance = Number(found?.[1] ?? near);
    if ( !rest || !distance || (found[1] && near && (found[1] !== near)) ) return null;
    return {...rest, outcome: {targeting: {type: "self"}, teleport: {distance}}};
  }
};

const ACTS = {when: "acts", actions: {tagsAny: ["cast"]}};
const LASTS = new RegExp(`^(?:(?:This|The) (?:effect|benefit|property|invisibility)|It) lasts (${W.DURATION})$`, "i");
/** What an invisible creature's own words take with it, or say of ending it by acting: null for any other sentence. */
function invisibleSentence(text) {
  if ( /^(?:Anything|Any equipment|Everything) you(?:'re| are)? (?:wear or carry|carry or wear|wearing or carrying|carrying or wearing) (?:is|becomes|turns) (?:also )?invisible(?: with you)?$/i.test(text) ) return [];
  const ends = /^(?:The (?:effect|invisibility)|This effect|It) ends(?: early)? if you (.+)$/i.exec(text)?.[1];
  return ends ? endings(ends) : null;
}
/** "attack or cast a spell" as what ends an effect, or null. */
const endings = text => (/^(?:make an attack|attack)(?:,? or cast a spell)$/i.test(text) ? ["attacks", structuredClone(ACTS)] : /^(?:make an attack|attack)$/i.test(text) ? ["attacks"] : null);

/**
 * What its user gets for a while: "become invisible until the end of your next turn (or until you attack or cast a spell)",
 * "gain resistance to fire damage for 1 minute", its duration also in a sentence of its own ("This effect lasts for 1 hour.").
 * What it gives is read by the passive readers.
 */
const selfBenefit = {
  id: "self-benefit",
  read(clause, context) {
    const [first, ...more] = sentencesOf(clause.outcome).map(sentence => sentence.replace(/\.$/, ""));
    const lead = new RegExp(`^(.+?)(?:,? (${W.DURATION})(?:,? or until you (.+))?)?$`, "i").exec(first);
    const said = more.map(sentence => LASTS.exec(sentence)?.[1] ?? null);
    const timed = [lead[2], ...said].filter(Boolean);
    const duration = (timed.length === 1) ? durationOf(timed[0]) : null;
    if ( !duration ) return null;
    const others = more.filter((_, index) => !said[index]);
    const early = lead[3] ? endings(lead[3]) : [];
    if ( !early ) return null;
    const row = {id: "effect-1", duration};
    const hidden = /^(?:magically )?(?:become|turn) invisible$/i.test(lead[1]);
    // What it leaves by hand: any other sentence, whole.
    const rest = sentences => (sentences.length ? {rest: `${sentences.join(". ")}.`} : {});
    const narrowed = sentences => sentences.some(sentence => NARROWS.test(sentence));
    if ( hidden ) {
      const read = others.map(invisibleSentence);
      if ( narrowed(others.filter((_, index) => !read[index])) ) return null;
      const endsWhen = [...early, ...read.filter(Boolean).flat()];
      return {...rest(others.filter((_, index) => !read[index])), outcome: {range: {type: "self"}, targeting: {type: "self"}, effects: [{...row, type: "condition", conditionId: conditionsOf("invisible")[0],
        ...(endsWhen.length ? {metadata: {endsWhen}} : {})}]}};
    }
    if ( early.length || narrowed(others) || !/^(?:gain|have) /i.test(lead[1]) ) return null;
    const part = {...clause, kind: "passive", text: `you ${lead[1]}`};
    const given = PASSIVE_READERS.map(reader => reader.read(part, context)).find(Boolean);
    if ( !given || given.rest ) return null;
    return {...rest(others), outcome: {range: {type: "self"}, targeting: {type: "self"}, effects: [{...row, type: "effect", name: context.name, ...(context.img ? {img: context.img} : {}),
      ruleElements: context.rules(given.ruleElements, "benefit")}]}};
  }
};

/** One thing given, "a +2 bonus to AC", as rules: what the passive readers read, and what only a while's benefit names. */
function given(part, clause, context) {
  const bonus = whole(String.raw`an? \+(\d+) bonus to (?:your )?(AC|Armor Class|attack rolls|attack and damage rolls|saving throws|ability checks)`, part);
  if ( bonus ) return [modifier({ac: ["defense.ac"], "armor class": ["defense.ac"], "attack rolls": ["attack"], "attack and damage rolls": ["attack", "damage"], "saving throws": ["save"], "ability checks": ["check"]}[bonus[2].toLowerCase()], Number(bonus[1]))];
  const sense = whole(String.raw`(darkvision|blindsight|tremorsense|truesight) (?:out to a range of|with a range of|out to) (\d+) feet`, part);
  if ( sense ) return [{type: "GrantSense", data: {sense: sense[1].toLowerCase(), range: Number(sense[2])}}];
  const hovers = whole("(a fly(?:ing)? speed .+?)(?:,? and (?:you )?can hover| \\(hover\\))", part);
  if ( hovers ) return given(hovers[1], clause, context)?.map(rule => ({...rule, data: {...rule.data, hover: true}})) ?? null;
  const mode = whole("(advantage|disadvantage) on attack rolls(?: you make)?", part);
  if ( mode ) return [{type: "RollMode", data: {domains: ["attack"], mode: mode[1].toLowerCase()}}];
  const read = PASSIVE_READERS.map(reader => reader.read({...clause, kind: "passive", text: `you gain ${part}`}, context)).find(Boolean);
  if ( read ) return (!read.rest && read.ruleElements?.length && !read.trigger && !read.attackRules) ? read.ruleElements : null;
  for ( const {0: joint, index} of part.matchAll(/,? and |, /g) ) {
    const first = given(part.slice(0, index), clause, context), second = first && given(part.slice(index + joint.length), clause, context);
    if ( second ) return [...first, ...second];
  }
  return null;
}
/** "(your|its) walking speed is doubled", "speed increases by 10 feet", "your melee weapon attacks deal an extra 1d6 fire damage". */
function enhanced(text) {
  const struck = whole(`(?:your|its) (melee )?weapon attacks deal an (?:extra|additional) (${W.DICE}) (${W.DAMAGE}) damage(?: on a hit)?`, text);
  if ( struck ) return [{type: "ExtraDamage", ...(struck[1] ? {predicate: {tagsAny: ["melee"]}} : {}), data: {domains: ["damage.weapon"], expression: diceOf(struck[2]), damageType: struck[3].toLowerCase()}}];
  const [, walking, more] = whole(String.raw`(?:your|its|(?:that|the) (?:creature|target)'s) (walking )?speed (?:is doubled|(?:increases|is increased) by (\d+) feet)`, text) ?? [null, null, null];
  if ( !/\bspeed (?:is|increases)\b/i.test(text) || !whole(String.raw`(?:your|its|(?:that|the) (?:creature|target)'s) .+`, text) || (walking && more) ) return null;
  if ( more ) return [modifier(["resources.movement.max", "speed"], Number(more))];
  return / is doubled$/i.test(text) ? [modifier([walking ? "speed.walk.multiplier" : "speed.multiplier"], 2)] : null;
}
const LIGHT = String.raw`(?:shed|cast|emit|project)(?:s|t?ing|ding)? (?:bright light in an? (\d+)-foot[- ]radius and dim light for (?:an additional|another) (\d+) feet|dim light in an? (\d+)-foot[- ]radius)`;
/** A person's own word ends it early: "until you use a bonus action to extinguish it", "dismiss it". Named as by hand. */
const AT_WILL = String.raw`until you (?:(?:use|take) an? (?:bonus )?action to (?:end|extinguish|dismiss|douse|speak|deactivate)\b(?:(?! or )[^.,]){0,50}|(?:end|dismiss|extinguish) (?:it|them|the (?:effect|light))(?: early)?(?: \((?:no action required|as an? (?:bonus )?action)\))?|speak the command word again)`;
/** A gesture with the item, which stays with its user: not thrown, planted or sent ahead. */
const GESTURE = String.raw`(?:mentally |magically )?(?:speak|say|utter|whisper|shake|rub|tap|twist|turn|press|squeeze|stroke|hold|raise|lift|ignite|kindle|open|activate) (?:it|(?:the|this|its|your|a)(?: (?!(?:and|then|to|at|into|on|onto|toward|off|above|over|around|near|under|against|with|from)\b)[\w']+){1,4})`;
/** Something made on its user ("create a flame above your head"), or the item lit ("causing the wisp to glow brighter"). */
const SHEDS = String.raw`(?:it|its [\w']+|the (?!(?:ground|floor|walls?|ceiling|air|sky|area)\b)[\w']+(?: (?!to\b)[\w']+)?)`;
const LIT = String.raw`(?:mentally |magically )?(?:create|conjure|form) an? (?:[\w-]+ ){1,3}(?:just )?(?:above|over|on|around) your (?:head|brow|shoulders?|chest|body|back|arms?|hands?|palms?|fingertips)|(?:caus(?:e|ing) )?${SHEDS}(?: to(?: (?:glow|ignite|flare)(?: brightly| brighter)?)?)?`;
/** Whether the words before a light leave it on its user, whose token sheds it. */
const litOnUser = text => scenery(text) && Boolean(whole(String.raw`(?:(?:${GESTURE}|${LIT})(?:,? (?:and|to)\b)?[,.]*\s*)*`, text));
const LASTING = String.raw`(?:The|This|These|Its?|Your) ?(?:[\w']+ ){0,3}?(?:lasts?|remains?|persists?)(?: lit| active)?`;

/**
 * What a use gives for a while to its user or a creature it reaches, in words other than self-benefit's: "For 1 minute, you gain a
 * +2 bonus to AC", "touch a willing creature. It gains a flying speed of 30 feet for 1 hour", "cause it to shed bright light ...".
 * Light alone may last until it is put out; anything else must say how long.
 */
const benefit = {
  id: "benefit",
  read(clause, context) {
    const rules = [], left = [], lead = [], durations = [];
    let about = null, concentration = false, open = false, light = false;
    const give = (found, who) => { rules.push(...found); const whose = /^(?:you|your)$/i.test(who) ? "self" : "other"; if ( about && (about !== whose) ) return false; about = whose; return true; };
    for ( const [index, said] of saidIn(clause.outcome).entries() ) {
      const sentence = bare(said);
      const held = whole(String.raw`${LASTING} (${W.DURATION})(?:,? or (${AT_WILL}))?`, sentence);
      const kept = whole(String.raw`${LASTING}(?: for)? as long as you (?:concentrate|maintain concentration) \(as if concentrating on a spell\),? (?:to a maximum of|up to|for up to) ((?:\d+|one) (?:minute|hour)s?)`, sentence);
      const quenched = whole(String.raw`${LASTING} (${AT_WILL})|Speaking the command word again (?:extinguishes|puts out|douses|ends) the \w+`, sentence);
      if ( held ) { durations.push(held[1]); if ( held[2] ) left.push(`ends early: ${held[2]}`); continue; }
      if ( kept ) { durations.push(`for ${kept[1]}`); concentration = true; continue; }
      if ( quenched ) { open = true; left.push(sentence); continue; }
      const shed = taken(`(?:(?:and|,) )*${LIGHT}`, sentence);
      if ( shed ) {
        const [, bright, more, dim] = shed.found;
        const until = whole(`(.*?),?(?: ?(${W.DURATION})(?:,? or (${AT_WILL}))?)?`, shed.left.trim());
        if ( light || !litOnUser([...lead, until[1]].join(". ")) ) return null;
        if ( until[2] ) durations.push(until[2]);
        if ( until[3] ) left.push(`ends early: ${until[3]}`);
        light = true;
        if ( !give([{type: "GrantLight", data: dim ? {bright: 0, dim: Number(dim)} : {bright: Number(bright), dim: Number(bright) + Number(more)}}], "you") ) return null;
        continue;
      }
      let text = sentence.replace(/^(?:For the duration|During this time|While the \w+ (?:exists?|remains?|lasts?)), /i, "");
      const before = whole(`(For [^,]+|Until [^,]+), (.+)`, text), after = before ? null : whole(`(.+?),? (${W.DURATION})`, text);
      const timed = before ? whole(W.DURATION, before[1])?.[0] : after?.[2];
      if ( before && !timed ) return null;
      text = before?.[2] ?? after?.[1] ?? text;
      const own = (index === 0) ? whole("(?:gain|grant yourself) (.+)", text) : null;
      const [, who, what] = own ? [null, "you", own[1]] : whole(String.raw`(you|it|(?:that|the) (?:creature|target)) (?:gains?|has|have) (.+)`, text) ?? whole(String.raw`the [\w']+ (?:gives?|grants?) (you|it|(?:that|the) (?:creature|target)) (.+)`, text) ?? [];
      const found = what ? given(what, clause, context) : enhanced(text);
      if ( found ) {
        if ( !give(found, who ?? /^\w+/.exec(text)[0]) ) return null;
        if ( timed ) durations.push(timed);
      } else if ( !rules.length && ((index === 0) || scenery(sentence)) ) {
        // "Summon a pair of wings from your back for 1 hour": what it gives comes after it, for as long.
        lead.push((timed ? text : sentence).replace(/\bsummon(?= (?:a pair of )?[\w' -]*\bwings\b)/i, ""));
        if ( timed ) durations.push(timed);
      } else left.push(sentence);
    }
    if ( light && !durations.length && !open ) left.push("no end stated: ended by hand");
    const notes = left.filter(entry => /^ends early: |^no end stated|^Speaking the command word/.test(entry) || any(`^${LASTING} until you `).test(entry));
    const rest = restOf(left.filter(entry => !notes.includes(entry)));
    // Light alone is as SRD gear's: until it is put out. Two durations may be two effects'.
    if ( !rest || !rules.length || (durations.length > 1) || (!durations.length && !(light && (rules.length === 1))) || (open && (durations.length || !light)) ) return null;
    const duration = durations.length ? durationOf(durations[0]) : null;
    if ( durations.length && !duration ) return null;
    const where = (about === "self") ? (scenery(lead.join(". ")) ? {range: {type: "self"}, targeting: {type: "self"}} : null) : reached(lead.join(". "), "that creature", clause.charges);
    if ( !where ) return null;
    const said = [...notes, ...(rest.rest ? [rest.rest.replace(/\.$/, "")] : [])];
    return {...(said.length ? {rest: `${said.join(". ")}.`} : {}), outcome: {...where, effects: [{id: "effect-1", type: "effect", name: context.name, ...(context.img ? {img: context.img} : {}),
      ...(duration ? {duration} : {}), ...(concentration ? {concentration: true} : {}), ruleElements: context.rules(rules, "benefit")}]}};
  }
};

const ROUNDS = {rounds: 1, minutes: 10, hours: 600, days: 14400};
/**
 * An area that stays: "create a 20-foot-radius sphere of fog centered on a point within 60 feet of you. The area is heavily obscured.
 * The fog lasts for 10 minutes." Its Difficult Terrain, and what a creature entering it or starting or ending its turn there meets.
 */
const lastingArea = {
  id: "lasting-area",
  read(clause, context) {
    const persistence = {triggers: []}, lead = [], left = [];
    let duration = null;
    const NAMED = String.raw`(?:The (?:area|ground|\w+)(?: in (?:the|that) area)?|That area|It)`;
    const WIND = String.raw`(?:,? or until a (?:strong wind|wind of moderate or greater speed)(?: \(at least \d+ miles per hour\))? disperses it)`;
    const sentences = saidIn(clause.outcome).map(bare);
    for ( let index = 0; index < sentences.length; index++ ) {
      const sentence = sentences[index];
      const obscured = whole(`${NAMED} (?:is|becomes) (lightly|heavily) obscured`, sentence) ?? whole(`The \\w+ (lightly|heavily) obscures the area`, sentence);
      const held = whole(`${LASTING} (?:in place )?(for (?:up to )?(?:\\d+|one) (?:round|minute|hour)s?)(${WIND})?`, sentence);
      const kept = whole(String.raw`${LASTING}(?: for)? as long as you (?:concentrate|maintain concentration) \(as if concentrating on a spell\),? (?:to a maximum of|up to|for up to) ((?:\d+|one) (?:minute|hour)s?)`, sentence);
      const met = whole(String.raw`(?:A|Any|Each) creature that (?:enters the (?:area|\w+) for the first time on a turn or (starts|ends) its turn there|(starts|ends) its turn (?:there|in the (?:area|\w+))) ((?:must|takes) .+)`, sentence);
      if ( obscured && !persistence.obscures ) persistence.obscures = obscured[1].toLowerCase();
      else if ( whole(`${NAMED} (?:is|becomes) difficult terrain`, sentence) ) persistence.difficultTerrain = {types: []};
      else if ( (held || kept) && !duration ) {
        duration = durationOf(held?.[1] ?? `for ${kept[1]}`);
        if ( kept ) persistence.concentration = true;
        if ( held?.[2] ) persistence.endsWhenReached = [{actions: {tagsAny: ["wind"]}}];
      } else if ( met && !persistence.triggers.length ) {
        const turn = (met[1] ?? met[2]).toLowerCase();
        const hurt = /^takes/i.test(met[3]) ? {outcome: befalls(met[3], context), more: sentences.slice(index + 1)} : savedAgainst([`It ${met[3]}`, ...sentences.slice(index + 1)], context);
        if ( !hurt?.outcome ) return null;
        persistence.triggers.push({on: [...(met[1] ? ["area.entered"] : []), (turn === "starts") ? "turn.started" : "turn.ended"], action: {schemaVersion: 1, id: `${context.action?.system?.definition?.id ?? "action:item"}:lasting`, label: context.name, tags: ["magical"],
          costs: {allOf: []}, ...(hurt.save ? {save: hurt.save} : {}), ...hurt.outcome}});
        index = sentences.length - hurt.more.length - 1;
      } else if ( !duration && !persistence.obscures && !persistence.difficultTerrain && !persistence.triggers.length && !takeArea(lead.join(". ")) ) lead.push(sentence);
      else left.push(sentence);
    }
    if ( !duration || !(persistence.obscures || persistence.difficultTerrain || persistence.triggers.length) ) return null;
    // A placed area's own point, or its user's Emanation, which its user is never in.
    const shaped = takeArea(lead.join(". ")), rest = restOf(left);
    const where = shaped?.placed ? reached(lead.join(". "), "each creature in the area", clause.charges) : null;
    return (where && rest) ? {...rest, outcome: {...where, area: {...where.area, persistence: {duration: {unit: "round", value: duration.value * ROUNDS[duration.units]}, ...persistence}}}} : null;
  }
};

export const ACTIVATED_READERS = [teleport, selfBenefit, savingThrow, itemAttack, healing, endConditions, lastingArea, benefit];
