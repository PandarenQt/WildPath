import {NATURAL_20_HIT} from "../dnd5e-to-wildpath.mjs";
import {abilityOf, conditionsOf, creatureTypesOf, damagePart, damageTypesOf, diceOf, durationOf, firstOf, saveOf, sentencesOf, W} from "./parse.mjs";
import {count} from "../saddlebag-to-dnd5e.mjs";

/**
 * Triggered readers: what the item does when something happens ("When you hit ...", "Whenever ..."). They read the
 * clause's `said` (its text less a leading "In addition," and the wearing). A reader gives `attackRules` for what is only
 * more of its own attacks' damage, else a `trigger` (its event) with the `outcome` it runs.
 */

const SIZES = ["tiny", "small", "medium", "large", "huge", "gargantuan"];
/** A weapon's own words, kept to known ones: any other after "this" or "it" may be a limit ("while raging", "the ignited blade"). */
const ARMS = "(?:(?:short|long|great|broad)?sword|scimitar|rapier|blade|sabre|saber|dagger|knife|(?:battle|great|hand)?axe|(?:war|light |throwing )?hammer|maul|mace|morningstar|flail|club|greatclub|"
  + "(?:war[ -])?pick|spear|javelin|lance|pike|glaive|halberd|polearm|trident|sickle|scythe|whip|(?:quarter|bow)?staff|(?:short|long|great)?bow|(?:(?:light|hand|heavy) )?crossbow|sling|blowgun|dart|net|shield)";
const OWN = `(?:made )?(?:with|using) (?:it|(?:this|the)(?: magic(?:al)?)? (?:weapon|${ARMS}))`;
const KIND = "(?:(melee|ranged) )?(?:(weapon|spell) )?";
const WHO = "an?|the";
/** Its hit: whom (1), with what kind of attack (2-3), its own or any (4), only on its turn (5), and what follows (6). */
const HIT = new RegExp(`^(?:(?:when(?:ever)?|if) )?you hit(?: ((?:${WHO}) [^,]+?))?(?: with an? ${KIND}attack)?( ${OWN})?( on your turn)?, (.+)$`, "i");
/** Its 20 on the die (kind 1-2, whom 3, what follows 4) or its Critical Hit (whom 1 or 4, kind 2-3, what follows 5). */
const TWENTY = new RegExp(`^(?:when(?:ever)?|if) you roll a 20 on (?:an?|the|your) ${KIND}attack roll ${OWN}(?: against ((?:${WHO}) [^,]+?))?, (.+)$`, "i");
const CRITICAL = new RegExp(`^(?:when(?:ever)?|if) you score a critical hit (?:against ((?:${WHO}) [^,]+?) )?(?:with an? ${KIND}attack )?${OWN}(?: against ((?:${WHO}) [^,]+?))?, (.+)$`, "i");
/** How often: once a turn, on any (1) or only on its own. */
const ONCE = /^(?:(once per turn|the first time (?:on )?each turn)|once on each of your turns|the first time (?:on|during) each of your turns|the first time on your turn)(?:,| that)? (?=when |you hit )/i;

/** Whom a hit is on, as the predicates a Trigger and an attack's own rule read (a Trigger's alone for a size); null when not understood. */
function whomOf(text) {
  if ( !text || /^(?:an?|the) (?:creature|target)$/i.test(text) ) return {trigger: [], attack: []};
  const [, size, way] = new RegExp(`^an? (${SIZES.join("|")}) or (smaller|larger) (?:creature|target)$`, "i").exec(text) ?? [];
  if ( size ) {
    const at = SIZES.indexOf(size.toLowerCase());
    return {trigger: [{oneOf: {path: "event.data.targetSize", values: /smaller/i.test(way) ? SIZES.slice(0, at + 1) : SIZES.slice(at)}}], attack: null};
  }
  if ( /^an? (?:creature|target) that(?:'s| is) missing any of its hit points$/i.test(text) ) return {trigger: null, attack: [{equals: {path: "attack.targetDamaged", value: true}}]};
  const types = creatureTypesOf(text.replace(/ creature$/i, ""));
  const of = path => [(types.length === 1) ? {equals: {path, value: types[0]}} : {oneOf: {path, values: types}}];
  return types ? {trigger: of("targetType"), attack: of("attack.targetType")} : null;
}

/** A hit's words as its moment: `{own, tags, whom, natural, once, then}`, or null. */
function hitOf(said) {
  const turn = ONCE.exec(said), text = (turn ? said.slice(turn[0].length) : said)
    .replace(/^(?:the )?first time you hit (.+?) on each of your turns (?=with |using )/i, (_, whom) => `you hit ${whom} `);
  const first = turn || (text !== said);
  const once = first ? {once: "turn", ...(turn?.[1] ? {} : {ownTurn: true})} : {};
  const hit = HIT.exec(text);
  if ( hit?.[5] ) once.ownTurn = true;
  const twenty = TWENTY.exec(text), critical = CRITICAL.exec(text);
  if ( hit && !first && !/^(?:when|if)/i.test(text) ) return null;
  const [kinds, target, then, own] = hit ? [[hit[2], hit[3]], hit[1], hit[6], Boolean(hit[4])]
    : twenty ? [[twenty[1], twenty[2]], twenty[3], twenty[4], true] : critical ? [[critical[2], critical[3]], critical[1] ?? critical[4], critical[5], true] : [];
  const whom = then && whomOf(target);
  if ( !whom || (critical?.[1] && critical[4]) ) return null;
  const tags = [...(critical ? ["critical"] : []), ...kinds.filter(Boolean).map(kind => kind.toLowerCase())];
  // An item's own attacks are its weapon's: a spell attack made with it is none of them.
  return (own && tags.includes("spell")) ? null : {own, then, whom, once, natural: Boolean(twenty), tags};
}

const TARGET = "(?:the (?:target|creature)(?: of the attack)?|(?:that|a) (?:creature|target)|the attacker|the attacking creature|it|them)";
const CHARGES = "expend (?:an?|one|\\d+) (?:of (?:its|your|(?:the|this) [\\w' -]{1,40}?) )?(?:remaining )?charges?(?: from (?:it|the [\\w-]+))?";
const MAY = new RegExp(`^you can (?:(?:choose to|immediately|also|magically) )*(?:use (?:your reaction|a reaction|a bonus action) to )?(?:${CHARGES} (?:as (?:part of the attack|a reaction) )?(?:to|and) )?(?:choose to )?(?=\\S)`, "i");
const AMOUNT = `(?:${W.DICE}|\\d+)`;
const LASTS = `(?: (${W.DURATION}))?`;

/** Half of the damage an own healing counts. */
const HALF = {type: "floor", value: {type: "divide", numerator: {type: "context", path: "amount"}, denominator: {type: "constant", value: 2}}};
/** What may happen to a creature, each as `[pattern, (its groups, its text) => pieces | null]`; a piece without the while it needs is null. */
const HARMS = [
  [`(?:takes?|taking|deals?|deal|suffers?) (?:an? )?(?:extra |additional )?(${AMOUNT}) (${W.DAMAGE}) damage(?: to ${TARGET})?(?: from (?:the|this) attack)?`,
    ([dice, type]) => ({damage: [[dice, type]]})],
  [`(?:(?:be|is|are|becomes?|knocked|falls?|knock|been) )*(?:${TARGET} )?(${W.CONDITIONS})(?: (?:of|by) (?:you|the attack))?${LASTS}`, ([names, during]) => {
    const duration = during ? durationOf(during) : null, ids = conditionsOf(names);
    return (ids && (duration || (ids.join() === "prone")) && !(during && !duration)) ? {effects: ids.map(conditionId => ({type: "condition", conditionId, ...(duration ? {duration} : {})}))} : null;
  }],
  [`(?:be |is )?(?:push|pushed|knock|knocked|shove|shoved|move|moved)(?: ${TARGET})?(?: back)?(?: up to)? (\\d+) feet (?:straight |directly )?away from you`, ([feet]) => ({push: {distance: Number(feet)}})],
  [`(?:(?:has|have) (?:its|their) |its |that creature's |the (?:target|creature)'s )(?:movement )?speed (?:is |becomes |be )?(?:reduced (?:by|to) )?(\\d+ feet|halved|0)${LASTS}`, ([change, during], text) => {
    const duration = during && durationOf(during), feet = /^(\d+) feet$/i.exec(change);
    if ( !duration || (feet && !/reduced by/i.test(text)) || (/^0$/.test(change) && /reduced by/i.test(text)) ) return null;
    return {effects: [{type: "effect", duration, ruleElements: [feet ? {type: "Modifier", data: {domains: ["resources.movement.max", "speed"], modifierType: "untyped", value: -Number(feet[1])}}
      : /^halved$/i.test(change) ? {type: "Modifier", data: {domains: ["speed.multiplier"], modifierType: "untyped", value: 0.5}}
        : {type: "ResourceCap", data: {resources: ["movement"], maximum: 0}}]}]};
  }],
  [`(?:can't|cannot|be unable to) take reactions${LASTS}`, ([during]) => (during && durationOf(during)
    ? {effects: [{type: "effect", duration: durationOf(during), ruleElements: [{type: "ResourceCap", data: {resources: ["reaction"], maximum: 0}}]}]} : null)]
].map(([source, make]) => [new RegExp(`^(?:${TARGET} (?=\\S))?(?:also )?${source}(?=$|,? and |, )`, "i"), make]);
/** What its user gets. */
const BOONS = [
  [`you (?:also |then |immediately )?(?:gain|regain) (${AMOUNT}) (temporary )?hit points?`, ([amount, temporary], text) => ((/regain/i.test(text) === !temporary)
    ? {healing: [{expression: diceOf(amount), healingType: temporary ? "temporary" : "healing"}]} : null)],
  [`you (?:also |then |immediately )?(?:gain|regain) (?:a number of )?(temporary )?hit points equal to (half )?(?:of )?the (?:amount of )?(?:extra )?(${W.DAMAGE}) damage (?:dealt|taken|it takes|the (?:target|creature) takes)`, ([temporary, half, type], text) => ((/regain/i.test(text) === !temporary)
    ? {healing: [{amount: {damage: [type.toLowerCase()]}, healingType: temporary ? "temporary" : "healing", ...(half ? {expression: HALF} : {})}]} : null)],
  [`(?:it|(?:the|this) [\\w-]+) regains (\\d+|one|an?) (?:of its )?(?:expended )?charges?`, ([amount]) => ({charges: count(amount)})]
].map(([source, make]) => [new RegExp(`^(?:also )?${source}(?=$|,? and |, )`, "i"), make]);

/**
 * A phrase read whole as the joined `kinds` it is, or null: `{damage: [[dice, type]], effects, push, healing, charges}`.
 * `bare`: a verb without its creature is still the other creature's ("or take ..."), not the user's ("you can take ...").
 */
function joined(text, kinds, {bare=false}={}) {
  const all = {};
  for ( let left = text; left; ) {
    if ( !bare && /^(?:also )?(?:take|be|become|have|fall|suffer)\b/i.test(left) ) return null;
    let made = null, found = null;
    for ( const [pattern, make] of kinds ) if ( (found = pattern.exec(left)) && (made = make(found.slice(1), found[0])) ) break;
    if ( !made ) return null;
    for ( const [key, value] of Object.entries(made) ) {
      if ( (key in all) && !Array.isArray(value) ) return null;
      all[key] = Array.isArray(value) ? [...(all[key] ?? []), ...value] : value;
    }
    left = left.slice(found[0].length).replace(/^(?:,? and |, )(?=\S)/i, "");
  }
  return Object.keys(all).length ? all : null;
}

const FAILS = /^(?:On a (?:failed save|failure)|If it fails), /i;
const HALVES = new RegExp(`^(?:On a success(?:ful save)?|If it succeeds), (?:${TARGET} )?(?:takes half as much damage(?: only| instead)?(?: and isn't (?:${W.CONDITION}|pushed|knocked prone))?|(?:only )?takes half (?:the|this|that) damage)$`, "i");
const REPEATS = new RegExp(`^(?:${TARGET}|A ${W.CONDITION} (?:creature|target)) can (?:repeat|make) (?:the|this|another) (?:SAVE|saving throw) at the (start|end) of each of its turns, ending the effect(?: on itself)? on a success$`, "i");
const REPEATS_FIRST = new RegExp(`^At the (start|end) of each of its turns, (?:${TARGET}|a ${W.CONDITION} (?:creature|target)) can (?:repeat|make) (?:the|another) (?:SAVE|saving throw), ending the effect(?: on itself)? on a success$`, "i");
const TICKS = new RegExp(`^(?:While (${W.CONDITION})(?: in this way)?, |(?:A|The) (?:creature|target) (${W.CONDITION}) in this way )(?:${TARGET} )?takes (${W.DICE}) (${W.DAMAGE}) damage at the (start|end) of each of its turns(?: for the duration)?$`, "i");
/**
 * The one kind of sentence that may be left by hand after what was read: more that follows from it. The clause's text has
 * no sentence without a rule in it (clausesOf), so any other may limit what was read ("This works only in sunlight").
 */
const MORE = /^(?:When you do|If you have the [\w' -]+? trait), (?!.*\b(?:can't|cannot|must|only|unless|again|once|instead|no longer|no effect|lose)\b)/i;
/** Whether a `rest` (null: none) only adds to what was read. */
const adds = rest => !rest || sentencesOf(rest).every(sentence => MORE.test(sentence));

/**
 * What a moment's words do to the other creature, and what its user gets: `{dice, effects, push, healing, charges, save, rest}`
 * (`save` with `failed` pieces, and `half`), every word of it read or named in `rest`. "X and must make a save or Y",
 * "force it to make a save. On a failed save, Y. On a success, half." Null when any of it isn't understood.
 */
function consequencesOf(then) {
  const asked = saveOf(then);
  if ( !asked && /\bsaving throw\b/i.test(then) ) return null;
  // "You can expend a charge to deal ... damage. When you do, it must ..." is one sentence, as "cause it to take ... and make a save" is.
  const told = (asked ? then.replace(asked.text, "SAVE") : then).replace(new RegExp(`\\. When you do, (?=${TARGET} (?:must|takes) )`, "i"), " and ");
  const [first, ...more] = sentencesOf(told).map(sentence => sentence.replace(/\.$/, ""));
  let caused = false;
  const free = first.replace(MAY, "").replace(new RegExp(`^cause (?:${TARGET}|(?:the|this) [\\w-]+) to (.+?)( and make an? SAVE)?$`, "i"), (_, what, save) => {
    caused = true;
    return `${what}${save ? save.replace("make", "must make") : ""}`;
  });
  let direct = {}, failed = null, half = false;
  if ( asked ) {
    const [forced, before, or] = new RegExp(`^(?:(.+?),? and )?(?:${TARGET} )?(?:must (?:also |then |immediately )?|force ${TARGET} to )(?:succeed on|make) an? SAVE(?: or (.+))?$`, "i").exec(free) ?? [];
    if ( !forced || (before && !(direct = joined(before, [...HARMS, ...BOONS], {bare: caused}))) ) return null;
    if ( or ) failed = joined(or, HARMS, {bare: true});
    else {
      const [, dealt] = new RegExp(`^${TARGET} (takes .+ damage) on a failed save, or half as much(?: damage)? on a success(?:ful (?:one|save))?$`, "i").exec(more[0] ?? "") ?? [];
      const said = dealt ?? (FAILS.test(more[0] ?? "") ? more[0].replace(FAILS, "") : null);
      if ( !said ) return null;
      more.shift();
      half = Boolean(dealt);
      failed = joined(said, HARMS, {bare: true});
    }
    if ( HALVES.test(more[0] ?? "") ) half = Boolean(more.shift());
    if ( !failed || (half && !failed.damage) ) return null;
  } else if ( !(direct = joined(free, [...HARMS, ...BOONS], {bare: caused})) ) return null;
  // What lasts may be saved against again, or hurt while it lasts.
  let repeat = null, tick = null;
  while ( more.length ) {
    const again = REPEATS.exec(more[0]) ?? REPEATS_FIRST.exec(more[0]), hurts = TICKS.exec(more[0]);
    if ( again && failed && !repeat ) repeat = `turn${/end/i.test(again[1]) ? "End" : "Start"}`;
    else if ( hurts && failed && !tick ) tick = {condition: (hurts[1] ?? hurts[2]).toLowerCase(), dice: hurts[3], type: hurts[4], event: /end/i.test(hurts[5]) ? "turn.ended" : "turn.started"};
    else break;
    more.shift();
  }
  if ( !more.every(sentence => MORE.test(sentence)) ) return null;
  const lasting = (failed?.effects ?? []).filter(effect => effect.duration);
  if ( (repeat && (!lasting.length || (lasting.length !== failed.effects.length))) || (tick && !lasting.some(effect => effect.conditionId === conditionsOf(tick.condition)[0])) ) return null;
  return {direct, ...(asked ? {save: asked.save, failed, half} : {}), repeat, tick, asks: /^you can\b/i.test(first), ...(more.length ? {rest: `${more.join(". ")}.`} : {})};
}

/** The rows of `effects` for an Action, each its id and (a custom one) its name and rules; `on`: with a save, its failure. */
const rowsOf = (effects, context, on) => effects.map((effect, index) => ({id: `effect-${index + 1}`, ...effect,
  ...((effect.type === "effect") ? {name: context.name, ...(context.img ? {img: context.img} : {}), ruleElements: context.rules(effect.ruleElements, "hit")} : {}), ...(on ? {saveOutcomePolicy: on} : {})}));

/** The Action of `consequencesOf`: a hit's (`rides`: its extra damage and its user's boons ride the attack) or another moment's. */
function outcomeOf(read, context, {rides=false}={}) {
  const {direct, save, failed, half, repeat, tick} = read;
  const dealt = (direct.damage ?? []).map(([dice, type], index) => ({...damagePart(dice, type, {id: `damage-${index + 1}`})}));
  const boons = (direct.healing ?? []).map((entry, index) => ({id: `healing-${index + 1}`, appliesTo: "source", ...entry}));
  // Only an attack's own dealing can be told to heal by it, and its rider can't be both sure and saved against.
  if ( !rides && boons.length ) return null;
  const effects = [...rowsOf(direct.effects ?? [], context), ...rowsOf(failed?.effects ?? [], context, "failure")].map((row, index) => ({...row, id: `effect-${index + 1}`,
    ...((repeat && row.duration && row.saveOutcomePolicy) ? {repeatSave: repeat} : {})}));
  if ( tick ) {
    const [conditionId] = conditionsOf(tick.condition), {duration} = effects.find(row => row.conditionId === conditionId);
    effects.push({id: `effect-${effects.length + 1}`, type: "effect", name: context.name, ...(context.img ? {img: context.img} : {}), duration, saveOutcomePolicy: "failure",
      // It goes with its condition, so the same condition from elsewhere doesn't bring it back.
      endsWhen: {when: "statusEnds", status: conditionId}, ...(repeat ? {repeatSave: repeat} : {}),
      ruleElements: context.rules([{type: "Trigger", data: {kind: "automation", event: tick.event, predicate: {hasCondition: conditionId},
        action: {schemaVersion: 1, id: "action:turn-damage", label: context.name, costs: {allOf: []}, range: {type: "self"}, targeting: {type: "self"}, damage: [damagePart(tick.dice, tick.type)]}}}], "turn-damage")});
  }
  const pushes = [direct.push, failed?.push].filter(Boolean);
  if ( pushes.length > 1 ) return null;
  const pool = direct.charges ? [...context.pools].filter(([, own]) => own.recovery !== "turn").map(([id]) => id) : [];
  if ( direct.charges && (pool.length !== 1) ) return null;
  const hurts = [...(rides ? [] : dealt), ...(failed?.damage ?? []).map(([dice, type], index) => damagePart(dice, type, {id: `damage-${dealt.length + index + 1}`, on: half ? "half" : "none"}))];
  const rider = {...((rides && dealt.length) ? {damage: dealt.map(({provenance: _provenance, ...part}) => part)} : {}), ...(boons.length ? {healing: boons} : {})};
  return {...(save ? {save} : {}), ...(hurts.length ? {damage: hurts} : {}), ...(effects.length ? {effects} : {}),
    ...(pushes.length ? {push: {...pushes[0], ...(failed?.push ? {on: "failure"} : {})}} : {}),
    ...(direct.charges ? {restores: [{resourceId: pool[0], amount: direct.charges}]} : {}), ...(Object.keys(rider).length ? {rider} : {})};
}

/** Only while its gear, when it needs attunement, is attuned. */
const attuned = ({gear}={}) => {
  const {identifier} = gear?.flags?.wildpath?.source ?? {};
  return ((gear?.system?.attunement === "required") && identifier) ? {whileFeature: identifier} : {};
};
/** Whether the item's converted attacks or Actions deal a damage already, `dice` of it. */
const deals = ({items}, dice, type) => items.flatMap(item => [...(item.system?.definition?.damage ?? []), ...(item.system?.definition?.rider?.damage ?? []),
  ...(item.system?.ruleElements ?? []).filter(rule => rule.type === "ExtraDamage").map(rule => rule.data)])
  .some(part => (part.damageType === type.toLowerCase()) && (JSON.stringify(part.expression) === JSON.stringify(diceOf(dice))));

/** Whether a clause's cost and charges are those its words `then` name, and only a thing its user may do has either. */
const paid = ({cost, charges}, then, asks) => (asks || !(cost || charges)) && (Boolean(cost) === /\b(?:re|bonus )action\b/i.test(then)) && (Boolean(charges) === /\bexpend\b/i.test(then)) && !charges?.more && !charges?.max;

/**
 * What hitting does: "When you hit a creature with this weapon", "When you roll a 20 on an attack roll made with it",
 * "Once on each of your turns when you hit a Large or smaller creature with a melee weapon attack", then extra damage, a
 * save, a condition, a push, a slowed speed, healing or charges. Sure extra damage is the attack's own (`attackRules`); what
 * its user may choose, or a rule of its own can't tell, is a Trigger answering the hit.
 */
const onHit = {
  id: "on-hit",
  read(clause, context) {
    const hit = !clause.limit && hitOf(clause.said);
    const read = hit && consequencesOf(hit.then);
    // Words naming no weapon on a weapon may mean only its own hits.
    if ( !read || (!hit.own && (context.type === "weapon")) || !paid(clause, sentencesOf(hit.then)[0], read.asks) ) return null;
    const {direct} = read, attackRules = [];
    // Each attack counts its own rule's once a turn; one Trigger counts for all of them.
    const sure = hit.own && !read.asks && !hit.once.ownTurn && !(hit.once.once && (context.attacks.length > 1)) && !hit.tags.includes("critical") && hit.whom.attack;
    if ( direct.damage && sure ) {
      const plain = !hit.natural && !hit.whom.attack.length;
      for ( const [dice, type] of direct.damage ) {
        // The converter has given it already, or gives it always where these words limit it.
        if ( deals(context, dice, type) ) { if ( plain ) continue; if ( !hit.natural ) return null; }
        attackRules.push({type: "ExtraDamage", ...(hit.whom.attack.length ? {predicate: (hit.whom.attack.length > 1) ? {all: hit.whom.attack} : hit.whom.attack[0]} : {}),
          data: {domains: [hit.tags.includes("melee") ? "damage.melee" : hit.tags.includes("ranged") ? "damage.ranged" : "damage"], expression: diceOf(dice), damageType: type.toLowerCase(),
            ...(hit.natural ? {natural: 20} : {}), ...hit.once}});
      }
      delete direct.damage;
    } else if ( direct.damage?.some(([dice, type]) => deals(context, dice, type)) ) return null;
    const rest = read.rest ? {rest: read.rest} : {};
    if ( !Object.keys(direct).length && !read.save ) return attackRules.length ? {attackRules, ...rest} : null;
    if ( !hit.whom.trigger ) return null;
    const outcome = outcomeOf(read, context, {rides: true});
    if ( !outcome ) return null;
    const parts = [...(hit.natural ? [structuredClone(NATURAL_20_HIT)] : []), ...hit.whom.trigger];
    return {
      ...(attackRules.length ? {attackRules} : {}),
      trigger: {event: "attack.hit", match: {phase: "interrupt", sourceTokenId: "{self}", ...(hit.tags.length ? {tagsAll: hit.tags} : {})}, ...(hit.own ? {ownAttack: true} : {}),
        ...(parts.length ? {triggerPredicate: (parts.length > 1) ? {all: parts} : parts[0]} : {}), ...hit.once, ...attuned(context), ...(read.asks ? {} : {policy: "always"})},
      outcome, ...rest
    };
  }
};

const FOE = "an?(?:other)?( hostile)? creature";
const NEAR = "(?: within (\\d+) feet of you)?( that you can see| you can see)?(?: within (\\d+) feet of you)?";
/** Another creature's hit on it, or damage from one: hostile (1 or 7), its nearness (2, 4 or 8, 10), being seen (3 or 9), its attack (5-6), and what follows (11). */
const STRIKES = `when(?:ever)? (?:(?:${FOE}${NEAR} hits you|you(?:'re| are) hit) (?:with|by) an? ${KIND}attack|you take damage from ${FOE}${NEAR})`;
const STRUCK = new RegExp(`^${STRIKES}, (.+)$`, "i");
const STRUCK_LAST = new RegExp(`^you can use your reaction ${STRIKES} to (.+)$`, "i");

/** What hitting its holder costs: "When a creature within 5 feet of you hits you with a melee attack, you can use your reaction to deal 1d6 cold damage to that creature". */
const onStruck = {
  id: "on-struck",
  read(clause, context) {
    const last = STRUCK_LAST.exec(clause.said), found = STRUCK.exec(clause.said) ?? last;
    if ( clause.limit || !found ) return null;
    const read = consequencesOf(last ? `you can use your reaction to ${found[11]}` : found[11]);
    if ( !read || !(read.save || read.direct.damage || read.direct.effects || read.direct.push) || !paid(clause, sentencesOf(clause.said)[0], read.asks) ) return null;
    const outcome = outcomeOf(read, context);
    if ( !outcome ) return null;
    const hostile = found[1] ?? found[7], feet = found[2] ?? found[4] ?? found[8] ?? found[10], sees = found[3] ?? found[9];
    const tags = [found[5], found[6]].filter(Boolean).map(kind => kind.toLowerCase());
    const parts = [...(hostile ? [{equals: {path: "toSource.{self}.hostile", value: true}}] : []), ...(feet ? [{atMost: {path: "toSource.{self}.distance", value: Number(feet)}}] : []), ...(sees ? [{equals: {path: "toSource.{self}.sees", value: true}}] : [])];
    return {trigger: {event: /you take damage/i.test(found[0]) ? "damage.applied" : "attack.hit", match: {phase: "interrupt", targetTokenId: "{self}", notSourceTokenId: "{self}", ...(tags.length ? {tagsAll: tags} : {})},
      ...(parts.length ? {triggerPredicate: (parts.length > 1) ? {all: parts} : parts[0]} : {}), ...attuned(context), ...(read.asks ? {} : {policy: "always"})}, outcome, ...(read.rest ? {rest: read.rest} : {})};
  }
};

const MOMENTS = [
  [/^(?:when(?:ever)?|each time) you finish a (short|long|short or long) rest, /i, ([rest]) => ({event: "rest.completed", ...(/ or /i.test(rest) ? {} : {parts: [{equals: {path: "event.data.restType", value: `${rest.toLowerCase()}Rest`}}]})})],
  [/^(?:when(?:ever)?|each time) you roll (?:for )?initiative, /i, () => ({event: "initiative.rolled"})],
  [/^at the (start|end) of each of your turns, /i, ([when]) => ({event: /start/i.test(when) ? "turn.started" : "turn.ended"})],
  [new RegExp(`^(?:when(?:ever)?|each time) you take (?:(${W.DAMAGES}) )?damage, `, "i"), ([types]) => {
    const each = types ? damageTypesOf(types).map(type => ({equals: {path: `event.data.damageTaken.${type}`, value: true}})) : [];
    return {event: "damage.taken", parts: each.length ? [(each.length > 1) ? {any: each} : each[0]] : []};
  }],
  [/^(?:when(?:ever)?|each time) you cast a spell(?: of (\d)(?:st|nd|rd|th) level or higher)?, /i, ([level]) => ({event: "action.cast", match: {tagsAll: ["cast"]}, ...(level ? {parts: [{atLeast: {path: "event.data.castLevel", value: Number(level)}}]} : {})})]
];

/** Healing, Temporary Hit Points or charges its holder gets at a moment of its own: "When you finish a long rest, you gain 10 temporary hit points." */
const onMoment = {
  id: "on-moment",
  read(clause, context) {
    if ( clause.limit || clause.cost || clause.charges ) return null;
    const [pattern, make] = MOMENTS.find(([entry]) => entry.test(clause.said)) ?? [];
    if ( !pattern ) return null;
    const {first, rest} = firstOf(clause.said.replace(pattern, ""));
    const boon = joined(first, BOONS);
    if ( !boon || !adds(rest) || boon.healing?.some(entry => entry.amount) ) return null;
    const {parts=[], ...event} = make(pattern.exec(clause.said).slice(1));
    const own = outcomeOf({direct: {charges: boon.charges}}, context);
    if ( !own ) return null;
    // Its Trigger may stand on the by-hand Action, which is neither worn nor attuned: it asks for its gear by name.
    if ( context.gear && (context.action || (context.gear.system.attunement === "required")) ) {
      const hasFeature = context.gear.flags?.wildpath?.source?.identifier;
      if ( !hasFeature ) return null;
      parts.push({hasFeature});
    }
    return {trigger: {kind: "automation", ...event, ...(parts.length ? {predicate: (parts.length > 1) ? {all: parts} : parts[0]} : {})},
      outcome: {range: {type: "self"}, targeting: {type: "self"}, ...own, ...(boon.healing ? {healing: boon.healing.map((entry, index) => ({id: `healing-${index + 1}`, ...entry}))} : {})}, ...(rest ? {rest} : {})};
  }
};

const TAKEN = `(?:when(?:ever)? (?:you take|(you or )?(an ally|(?:a|another|a friendly) creature)( (?:that )?you can see)? within (\\d+) feet of you takes) (?:(${W.DAMAGES}) )?damage)`;
const REDUCE = `reduce (?:the|that)(?: ${W.DAMAGE})? damage(?: (?:you|they) take| it takes)? by (\\d+d\\d+)(?: \\+ (?:(\\d+)|your (${W.ABILITY}) modifier))?`;
/** "When you (an ally you can see within 15 feet of you) take fire damage, you can use your reaction (to expend 1 charge) to reduce the damage by 1d10 + 4", the event before or after. */
// shortcut: a hit that also deals another type is reduced as a whole, until reduceDamage names its types.
const reduceDamage = {
  id: "reduce-damage",
  read(clause, context) {
    if ( clause.cost !== "reaction" ) return null;
    const {first, rest} = firstOf(clause.said);
    const spend = "(?:expend [^.,]{1,50}? charges? (?:to|and) )?";
    const found = new RegExp(`^${TAKEN}, you can use your reaction to ${spend}${REDUCE}$`, "i").exec(first)
      ?? new RegExp(`^you can use your reaction ${TAKEN} to ${spend}${REDUCE}$`, "i").exec(first);
    if ( !found || !adds(rest) ) return null;
    const [, also, other, sees, feet, types, dice, flat, ability] = found;
    const at = key => `toTarget.{self}.${key}`;
    const near = other ? [{atMost: {path: at("distance"), value: Number(feet)}}, ...(sees ? [{equals: {path: at("sees"), value: true}}] : []),
      ...(/ally|friendly/i.test(other) ? [{equals: {path: at("hostile"), value: false}}] : []), ...((also || /^a creature$/i.test(other)) ? [] : [{not: {equals: {path: at("self"), value: true}}}])] : [];
    return {
      trigger: {event: "damage.applied", match: {phase: "before", ...(other ? {} : {targetTokenId: "{self}"}), ...(types ? {tagsAny: damageTypesOf(types).map(type => `damage:${type}`)} : {})},
        ...(near.length ? {triggerPredicate: {all: near}} : {}), ...attuned(context)},
      outcome: {range: {type: "self"}, targeting: {type: "self"}, rider: {reduceDamage: {dice: diceOf(dice),
        ...(flat ? {bonus: {type: "constant", value: Number(flat)}} : {}), ...(ability ? {bonus: {type: "ability-modifier", ability: abilityOf(ability)}} : {})},
        ...(other ? {protects: "target"} : {})}},
      ...(rest ? {rest} : {})
    };
  }
};

export const TRIGGERED_READERS = [onHit, onStruck, onMoment, reduceDamage];
