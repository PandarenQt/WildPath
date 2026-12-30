/**
 * Rules a converted document's own text states and its converted data must therefore hold, each `[label, text, data]`: where
 * `text` matches and `data` (a pattern, or one made from the match) is nowhere in what was converted, the document gets a
 * note. It is no reader: it only keeps the conversion report from saying nothing about a rule that is missing. Wide on the
 * data's side, so it misses some; what it wrongly finds is listed, with why, in REVIEWED.
 * shortcut: the SRD's documents only (convert-dnd5e-srd.mjs); upgrade by reading a book's too once its false finds can be
 * reviewed outside the repository.
 */
const TURN = "(?:its|your|their|the [\\w' ]{1,30}?) turns";
const TYPES = "Aberration|Beast|Celestial|Construct|Dragon|Elemental|Fey|Fiend|Giant|Humanoid|Monstrosity|Ooze|Plant|Undead";
const FACTS = Object.freeze([
  ["which creature type it can target", new RegExp(`\\b(?:Target|Choose|Touch|targets?) (?:a|an|one|up to \\w+) (?:willing )?(${TYPES})s?\\b`, "u"), type => new RegExp(type, "iu")],
  ["its Difficult Terrain", /\b(?:turns?|becomes?|into|counts? as|is|are) Difficult Terrain/iu, /difficult|terrain/iu],
  ["its repeated save", /\brepeats? (?:the|its|this) sav/iu, /repeat|elapsed/iu],
  ["half its damage on a miss", /\bhalf (?:as much|the|that) damage[^.]*\bon a miss|\bMiss: Half damage/iu, /missOutcome/u],
  ["the DC to escape it", /\bescape DC/iu, /escapeDC/u],
  ["what happens at the start of each turn", new RegExp(`\\bat the start of each of ${TURN}`, "iu"), /turn\.started|turnStart|"drift"/u],
  ["what happens at the end of each turn", new RegExp(`\\bat the end of each of ${TURN}`, "iu"), /turn\.ended|turnEnd|repeatSave/u],
  ["the condition it gives", /\btargets? (?:also )?(?:has|have) the (\w+) condition/iu, condition => new RegExp(condition, "iu")],
  ["its Disadvantage", /\bDisadvantage\b/u, /disadvantage/iu],
  ["its Advantage", /\b(?:has|have|with|gains?|gives? \w+) Advantage\b/u, /(?<!dis)advantage/iu],
  ["its Temporary Hit Points", /\bgains? (?:\w+ ){0,4}Temporary Hit Points/iu, /temp/iu],
  ["its light", /\b(?:sheds?|casts?|shedding) (?:Bright|Dim) Light/iu, /light|bright/iu],
  ["its change of Speed", /\bSpeed (?:is reduced|is halved|increases|is 0|becomes)/u, /movement|speed/iu],
  ["its Resistance or Immunity", /\b(?:has|have|gains?) (?:Resistance|Immunity)\b/u, /resist|immun/iu],
  ["its reroll", /\breroll/iu, /reroll|testOffer|empower/iu],
  ["its Initiative swap", /\bswap your Initiative/iu, /swap/iu],
  ["its second target", /\btarget a second creature/iu, /count/iu]
]);

/** Finds read and found to be no gap: the document ("<creature>: <part>" for a stat block's), the fact, and why. */
export const REVIEWED = Object.freeze({
  "Conjure Fey": {"the condition it gives": "the spirit it summons gives it"},
  "Draconic Spirit: Breath Weapon": {"its Resistance or Immunity": "names its damage type, which is a choice"},
  "Draconic Spirit: Shared Resistances": {"its Resistance or Immunity": "Summon Dragon's own choice gives it"},
  "Dwarven Resilience": {"its Resistance or Immunity": "its species' trait step gives it"},
  "Heightened Focus": {"its Temporary Hit Points": "Patient Defense's own rule from Monk level 10"},
  "Heightened Spell": {"its Disadvantage": "its cast option marks the save (set-save heightened)"},
  "Mithral Armor": {"its Disadvantage": "takes the armor's away (dropsRules)"},
  "Potion of Diminution: Enlarge/Reduce": {"its Advantage": "Enlarge's, which this potion never gives"},
  "Potion of Growth: Enlarge/Reduce": {"its Disadvantage": "Reduce's, which this potion never gives"},
  Wish: {"its Disadvantage": "an example of a wish", "its Advantage": "an example of a wish", "its reroll": "an example of a wish"}
});

/** A converted description as plain words, without dnd5e's own notes on its automation. */
const words = html => String(html ?? "").replace(/<section[^>]*foundry-note[\s\S]*?<\/section>/giu, " ").replace(/&amp;/gu, "&")
  .replace(/@\w+\[[^\]]*\]\{([^}]*)\}/gu, "$1").replace(/&Reference\[(?:\w+=)?([^\] ]+)[^\]]*\](?:\{([^}]*)\})?/gu, (all, id, label) => label ?? id)
  .replace(/<[^>]+>/gu, " ").replace(/\s+/gu, " ").replace(/ Foundry Note .*$/u, "");
/** What was converted, without its words: a rule only its text or a name speaks of is not there. */
const WORDS = new Set(["description", "conversion", "img", "name", "label", "source", "unidentified"]);
const dataOf = value => JSON.stringify(value, (key, part) => (WORDS.has(key) ? undefined : part));

/** The facts of `text` that `data` lacks, by label, but those REVIEWED names for `name`. */
export function missingFacts(name, text, data) {
  const plain = words(text), held = dataOf(data);
  // A spell an item casts is named after both ("Ring of Three Wishes: Wish").
  const reviewed = REVIEWED[name] ?? REVIEWED[name.split(": ").pop()] ?? {};
  return FACTS.filter(([label, said, needed]) => {
    const match = said.exec(plain);
    return match && !((typeof needed === "function") ? needed(match[1]) : needed).test(held) && !reviewed[label];
  }).map(([label]) => label);
}

/**
 * A conversion result (`convertItem`'s or `convertActor`'s) with a note for each fact its text states and its data lacks, on
 * the converted Item too, so its sheet says "partly by hand". A creature's (`actor`) are its parts', each by the part's own
 * text, without the spells it casts; a spell an item (`document`) casts is a cast note, counted on the spell (censusNotes).
 * One that already has a note of something left by hand, or is all narrative, is left: its row and its sheet say so.
 */
export function withTextFacts(result, {actor=null, document=null}={}) {
  const groups = Map.groupBy((actor?.items ?? result.items).filter(item => !actor || (item.flags?.wildpath?.source?.type !== "spell")),
    item => item.flags?.wildpath?.source?.id ?? item._id);
  for ( const [id, items] of groups ) {
    const [first] = items;
    const own = first.flags?.wildpath?.conversion;
    if ( !own || items.some(item => (item.flags.wildpath?.conversion?.notes ?? []).some(note => /by hand|not automated/u.test(note))) ) continue;
    const name = first.name.replace(/ \((?:attack|save)\)$/iu, "");
    for ( const label of missingFacts(actor ? `${actor.name}: ${name}` : name, first.system.description, [items, actor?.system]) ) {
      const note = `unread: ${label}, which its text names, is by hand`;
      own.notes.push(note);
      result.notes.push(actor ? `${first.name}: ${note}` : note);
      if ( document && (id !== document._id) ) (result.castNotes ??= []).push(note);
    }
  }
  return result;
}
