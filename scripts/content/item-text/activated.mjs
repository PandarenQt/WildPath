import {PASSIVE_READERS} from "./passive.mjs";
import {conditionsOf, durationOf, firstOf, sentencesOf, W} from "./parse.mjs";

/**
 * Activated readers: what using it does, folded into the by-hand Action the clause belongs to. The clause's `outcome` is
 * its words after what the use costs ("become invisible for 1 minute. ..."); its cost, charges and limit are the Action's
 * and already checked. What is neither read nor named in `rest` must make a reader refuse.
 */

/** "teleport up to 30 feet to an unoccupied space (that) you can see (within 30 feet of you)". */
const teleport = {
  id: "teleport",
  read(clause) {
    const {first, rest} = firstOf(clause.outcome);
    const found = /^(?:magically |instantly |immediately )?teleport(?: yourself)?(?: up to (\d+) feet(?: away)?)? (?:to|into) an unoccupied space(?: that)? you can see(?: within (\d+) feet of you)?$/i.exec(first);
    const distance = Number(found?.[1] ?? found?.[2]);
    if ( !distance || (found[1] && found[2] && (found[1] !== found[2])) ) return null;
    return {outcome: {targeting: {type: "self"}, teleport: {distance}}, ...(rest ? {rest} : {})};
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
    if ( hidden ) {
      const read = others.map(invisibleSentence);
      const endsWhen = [...early, ...read.filter(Boolean).flat()];
      return {...rest(others.filter((_, index) => !read[index])), outcome: {range: {type: "self"}, targeting: {type: "self"}, effects: [{...row, type: "condition", conditionId: conditionsOf("invisible")[0],
        ...(endsWhen.length ? {metadata: {endsWhen}} : {})}]}};
    }
    if ( early.length || !/^(?:gain|have) /i.test(lead[1]) ) return null;
    const part = {...clause, kind: "passive", text: `you ${lead[1]}`};
    const given = PASSIVE_READERS.map(reader => reader.read(part, context)).find(Boolean);
    if ( !given || given.rest ) return null;
    return {...rest(others), outcome: {range: {type: "self"}, targeting: {type: "self"}, effects: [{...row, type: "effect", name: context.name, ...(context.img ? {img: context.img} : {}),
      ruleElements: context.rules(given.ruleElements, "benefit")}]}};
  }
};

export const ACTIVATED_READERS = [teleport, selfBenefit];
