/**
 * The least and most of each type of an outcome's two ends ({min, max}, each with `components`: outcomeEnds, or a creature's
 * damage after its defenses), in the order its parts list them; none for null.
 * @param {{min: {components?: any[]}, max: {components?: any[]}}|null|undefined} ends
 * @param {string} [typeKey]
 * @returns {{type: string, min: number, max: number}[]}
 */
export function amountRanges(ends, typeKey="damageType") {
  const ranges = new Map();
  for ( const end of ends ? /** @type {const} */ (["min", "max"]) : [] ) {
    for ( const component of ends?.[end]?.components ?? [] ) {
      // A penalty came off the other parts already.
      if ( component.metadata?.subtract ) continue;
      const type = component[typeKey] ?? "";
      if ( !ranges.has(type) ) ranges.set(type, {type, min: 0, max: 0});
      ranges.get(type)[end] += Number(component.amount) || 0;
    }
  }
  return [...ranges.values()];
}

/**
 * Ranges in words: "4~11 Fire + 1~6 Cold", a fixed amount as its one number; null without any.
 * @param {readonly {type: string, min: number, max: number}[]} ranges
 * @param {{i18n: any, typeLabel?: (type: string) => string}} words
 */
export function rangesText(ranges, {i18n, typeLabel=() => ""}) {
  const between = ({min, max}) => ((min === max) ? String(min) : i18n?.format("WILDPATH.PROMPT.Configure.Between", {min, max}) ?? `${min}~${max}`);
  return ranges.map(range => `${between(range)} ${typeLabel(range.type)}`.trim()).join(" + ") || null;
}

/**
 * What an Action does to one target, in words (foundryActionOutcomes): each `{text, warning}`, a warning what it would make of
 * the creature at 0 Hit Points or what stops it. Amounts read "4~11 Fire on a hit"; those of a creature its user knows no
 * defenses of say so.
 * @param {any} entry
 * @param {{i18n: any, typeLabel?: (type: string) => string}} words
 * @returns {{text: string, warning: boolean}[]}
 */
export function outcomeLines(entry, {i18n, typeLabel}) {
  const say = (key, data={}) => i18n.format(`WILDPATH.OUTCOME.${key}`, data);
  const amount = figure => {
    const text = rangesText(figure.ranges, {i18n, typeLabel}) ?? "0";
    const each = figure.each && rangesText([{type: "", ...figure.each}], {i18n});
    return each ? say(entry.attack ? "AllHit" : "Several", {amount: text, count: entry.count, each}) : text;
  };
  const lines = [];
  const {damage, healing, fate} = entry;
  if ( damage ) {
    const full = amount(damage.full);
    const dealt = entry.save ? say("Failed", {amount: full}) : (entry.attack && !damage.full.each) ? say("Hit", {amount: full}) : full;
    const all = [dealt, ...(damage.saved ? [say("Saved", {amount: amount(damage.saved)})] : [])];
    lines.push(...all.map(text => (entry.adjusted ? text : say("Unadjusted", {amount: text}))));
  }
  if ( healing ) lines.push(say(entry.temporary ? "Temporary" : "Heals", {amount: rangesText(healing.ranges, {i18n}) ?? "0"}));
  const warnings = entry.blocked.map(({key, data}) => i18n.format(key, {...data, cause: data.cause ? i18n.localize(data.cause) : ""}));
  if ( fate?.least ) warnings.push(say(`Fate.${fate.least}.${fate.when}`));
  if ( fate?.most && (fate.most !== fate.least) ) warnings.push(say(`Fate.${fate.most}.could`));
  return [...lines.map(text => ({text, warning: false})), ...warnings.map(text => ({text, warning: true}))];
}
