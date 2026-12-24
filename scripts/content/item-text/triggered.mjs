import {NATURAL_20_HIT} from "../dnd5e-to-wildpath.mjs";
import {abilityOf, conditionsOf, damageTypesOf, diceOf, durationOf, firstOf, saveOf, W} from "./parse.mjs";

/**
 * Triggered readers: what the item does when something happens ("When you hit ...", "Whenever ..."). They read the
 * clause's `said` (its text less a leading "In addition," and the wearing). A reader gives `attackRules` for what is only
 * more of its own attacks' damage, else a `trigger` (its event) with the `outcome` it runs.
 */

const OWN = String.raw`(?:made )?(?:with|using) (?:this|the|it)(?: magic)?(?: [\w-]+)?`;
/** Its own attack's hit (1), or a 20 on its roll (2), and what follows (3): "When you hit a creature with this weapon, ...". */
const LEAD = new RegExp(String.raw`^(?:when(?:ever)?|if) you (?:(hit)(?: (?:a|the) (?:creature|target))?(?: with an attack)?|(roll a 20) on (?:an|the) attack roll) ${OWN}, (.+)$`, "i");
const TARGET = "(?:the (?:target|creature)|that (?:creature|target)|it)";
/** An attack's own extra damage on a d20's 20, for its `attackRules`. */
const onTwenty = (dice, type) => ({type: "ExtraDamage", data: {domains: ["damage"], expression: diceOf(dice), damageType: type.toLowerCase(), natural: 20}});

/** "When you roll a 20 on an attack roll made with this weapon, the target takes an extra 2d6 fire damage." */
const naturalTwentyDamage = {
  id: "natural-20-damage",
  read(clause) {
    const [, , twenty, then] = LEAD.exec(clause.said) ?? [];
    const {first, rest} = firstOf(then ?? "");
    const found = twenty && new RegExp(`^${TARGET} takes an (?:extra|additional) (${W.DICE}) (${W.DAMAGE}) damage$`, "i").exec(first);
    return found ? {attackRules: [onTwenty(found[1], found[2])], ...(rest ? {rest} : {})} : null;
  }
};

/**
 * A save its hit (or its 20) forces, a condition on a failure: "When you hit a creature with this weapon, (you can expend 1
 * of its charges to force it to make / it must succeed on) a DC 15 Wisdom saving throw (or be / . On a failed save, it is)
 * frightened until the end of your next turn", with extra damage before it on a 20. Prone lasts by itself; any other
 * condition needs its duration.
 */
const hitSave = {
  id: "hit-save",
  read(clause) {
    const [, hit, twenty, then] = LEAD.exec(clause.said) ?? [];
    const asked = then && saveOf(then);
    if ( !asked ) return null;
    const {first, rest} = firstOf(then.replace(asked.text, "SAVE"), /^On a (?:failed save|failure), /i);
    const outcome = `(?:(?:be|is|becomes?|knocked|falls?) ){1,2}(${W.CONDITION})(?: (?:of|by) you)?(?: (${W.DURATION}))?`;
    const forced = new RegExp(`^(?:${TARGET} takes an (?:extra|additional) (${W.DICE}) (${W.DAMAGE}) damage and )?(?:${TARGET} )?(?:must (?:succeed on|make) an? |you can (?:expend [^.,]+? charges? to )?force ${TARGET} to (?:make|succeed on) an? )SAVE(?: or |\\. On a (?:failed save|failure), ${TARGET} )${outcome}$`, "i")
      .exec(first);
    if ( !forced ) return null;
    const [, dice, type, condition, during] = forced;
    const [conditionId] = conditionsOf(condition), duration = during ? durationOf(during) : null;
    if ( (conditionId !== "prone") && !duration ) return null;
    // Extra damage no save halves is the attack's own: only its 20's is read (every hit's is the converter's).
    if ( dice && !twenty ) return null;
    return {
      ...(dice ? {attackRules: [onTwenty(dice, type)]} : {}),
      trigger: {event: "attack.hit", match: {phase: "interrupt", sourceTokenId: "{self}"}, ownAttack: true, ...(hit ? {} : {triggerPredicate: structuredClone(NATURAL_20_HIT)}),
        ...(/\byou can\b/i.test(first) ? {} : {policy: "always"})},
      outcome: {save: asked.save, effects: [{id: "effect-1", type: "condition", conditionId, saveOutcomePolicy: "failure", ...(duration ? {duration} : {})}]},
      ...(rest ? {rest} : {})
    };
  }
};

const TAKEN = `(?:when(?:ever)? you take (?:(${W.DAMAGES}) )?damage)`;
const REDUCE = `reduce (?:the|that)(?: ${W.DAMAGE})? damage(?: you take)? by (\\d+d\\d+)(?: \\+ (?:(\\d+)|your (${W.ABILITY}) modifier))?`;
/** "When you take fire damage, you can use your reaction (to expend 1 charge) to reduce the damage by 1d10 + 4", the event before or after. */
// shortcut: a hit that also deals another type is reduced as a whole, until reduceDamage names its types.
const reduceDamage = {
  id: "reduce-damage",
  read(clause) {
    if ( clause.cost !== "reaction" ) return null;
    const {first, rest} = firstOf(clause.said);
    const spend = "(?:expend [^.,]{1,50}? charges? (?:to|and) )?";
    const found = new RegExp(`^${TAKEN}, you can use your reaction to ${spend}${REDUCE}$`, "i").exec(first)
      ?? new RegExp(`^you can use your reaction ${TAKEN} to ${spend}${REDUCE}$`, "i").exec(first);
    if ( !found ) return null;
    const [, types, dice, flat, ability] = found;
    return {
      trigger: {event: "damage.applied", match: {phase: "before", targetTokenId: "{self}", ...(types ? {tagsAny: damageTypesOf(types).map(type => `damage:${type}`)} : {})}},
      outcome: {range: {type: "self"}, targeting: {type: "self"}, rider: {reduceDamage: {dice: diceOf(dice),
        ...(flat ? {bonus: {type: "constant", value: Number(flat)}} : {}), ...(ability ? {bonus: {type: "ability-modifier", ability: abilityOf(ability)}} : {})}}},
      ...(rest ? {rest} : {})
    };
  }
};

export const TRIGGERED_READERS = [naturalTwentyDamage, hitSave, reduceDamage];
