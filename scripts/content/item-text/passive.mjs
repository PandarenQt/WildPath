import {conditionsOf, damageTypesOf, abilityOf, skillOf, W} from "./parse.mjs";

/**
 * Passive readers: one thing its holder has, always, while it is worn or held. The clause is one part of a sentence with
 * its subject written back ("you have resistance to cold damage"), the wearing left out; any other condition or limit
 * stays in the text, so a pattern matching the whole clause (`^...$`) reads nothing it doesn't account for.
 * `activated.mjs` reads what a use gives for a while with these same readers.
 */

const HAVE = String.raw`you (?:also )?(?:have|gain|are)`;
const whole = (source, clause) => new RegExp(`^${source}$`, "i").exec(clause.text);

/** "you have resistance to cold and fire damage", "you are immune to poison damage", "you can't be charmed", "immunity to being frightened". */
const defenses = {
  id: "defenses",
  read(clause) {
    const damage = whole(`${HAVE} (resistance|resistant|immunity|immune) to (${W.DAMAGES}) damage`, clause);
    const types = damage && damageTypesOf(damage[2]);
    if ( types ) return {ruleElements: [{type: /^res/i.test(damage[1]) ? "GrantResistance" : "GrantImmunity", data: {damageTypes: types}}]};
    const against = whole(`${HAVE} (?:immunity|immune) to (?:being |the )?(${W.CONDITIONS})(?: conditions?)?`, clause) ?? whole(`you (?:can't|cannot) be (${W.CONDITIONS})`, clause);
    // "immune to poison" alone may mean its damage, its condition or both.
    const conditions = against && !/\bpoison\b/i.test(against[1]) && conditionsOf(against[1]);
    return conditions ? {ruleElements: [{type: "ConditionImmunity", data: {conditions}}]} : null;
  }
};

const MADE = "(?: you make)?";
const SKILLED = `${W.ABILITY} \\(${W.SKILL}\\)(?: checks)?`;
/** "you have advantage on Dexterity (Stealth) checks", "... Strength saving throws", "... initiative rolls", "... saving throws against being charmed". */
const rollModes = {
  id: "roll-modes",
  read(clause) {
    const [, mode, on] = whole(`you (?:also )?(?:have|gain) (advantage|disadvantage) on (?:all |any )?(.+)`, clause) ?? [];
    if ( !on ) return null;
    const give = (domains, predicate=null) => ({ruleElements: [{type: "RollMode", ...(predicate ? {predicate} : {}), data: {domains, mode: mode.toLowerCase()}}]});
    const is = source => new RegExp(`^${source}$`, "i").exec(on);
    if ( is(`${SKILLED}(?:(?:, (?:and )?| and )${SKILLED})* checks?${MADE}`) ) {
      return give([...on.matchAll(new RegExp(`\\((${W.SKILL})\\)`, "gi"))].map(match => `check.${skillOf(match[1])}`));
    }
    const ability = is(`(${W.ABILITY})(?: and (${W.ABILITY}))? (checks?|saving throws?)${MADE}`);
    if ( ability ) return give([ability[1], ability[2]].filter(Boolean).map(name => `${/^check/i.test(ability[3]) ? "check" : "save"}.${abilityOf(name)}`));
    if ( is("initiative(?: rolls)?") ) return give(["initiative"]);
    const against = is(`saving throws?${MADE} (?:against|to avoid|to resist)(?: being| becoming)? (${W.CONDITIONS})`);
    const conditions = against && !/\bpoison\b/i.test(against[1]) && conditionsOf(against[1]);
    if ( conditions ) return give(["save"], {tagsAny: conditions.map(id => `against:${id}`)});
    if ( is(`(?:saving throws|ability checks)${MADE}`) ) return give([/^saving/i.test(on) ? "save" : "check"]);
    return is(`saving throws${MADE} against spells and other magical effects`) ? give(["save"], {tagsAny: ["magical"]}) : null;
  }
};

/** "you gain a flying speed of 30 feet", "you have a climbing speed equal to your walking speed". */
const movement = {
  id: "movement",
  read(clause) {
    const [, mode, feet] = whole("you (?:also )?(?:have|gain) a (climb|swim|fly|burrow)(?:m?ing)? speed (?:of (\\d+) feet|equal to your (?:walking )?speed)", clause) ?? [];
    return mode ? {ruleElements: [{type: "GrantMovement", data: {mode: mode.toLowerCase(), distance: feet ? Number(feet) : {type: "context", path: "actorSystem.resources.movement.max"}}}]} : null;
  }
};

export const PASSIVE_READERS = [defenses, rollModes, movement];
