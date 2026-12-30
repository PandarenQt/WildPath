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
