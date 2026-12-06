/**
 * A creature's stat-block variant (gap cluster p-variant): one stat block printed for several kinds of creature, some of
 * its rows marked "(Spider Only)" (a Giant Insect's spider, centipede or wasp, chosen as it is summoned; a stat block the
 * GM picks a kind for). The variant is a word in `flags.wildpath.variant`; a row limited to it `requires` it, read where
 * an Action's `requires` is read (requiresContext's `actor`):
 * `{equals: {path: VARIANT_PATH, value: "spider"}}`, or `{oneOf: {path: VARIANT_PATH, values: ["hunter", "sage"]}}`.
 */
export const VARIANT_PATH = "actor.flags.wildpath.variant";

/** The variants its Items' `requires` name, in the order first named: the choices its sheet offers. */
export function creatureVariants(items) {
  const found = new Set();
  const visit = node => {
    if ( Array.isArray(node) ) return node.forEach(visit);
    if ( !node || (typeof node !== "object") ) return;
    if ( node.equals?.path === VARIANT_PATH ) found.add(node.equals.value);
    if ( (node.oneOf?.path === VARIANT_PATH) && Array.isArray(node.oneOf.values) ) node.oneOf.values.forEach(value => found.add(value));
    Object.values(node).forEach(visit);
  };
  for ( const item of items ?? [] ) visit(item?.system?.definition?.requires);
  return [...found].filter(value => (typeof value === "string") && value);
}

/**
 * Its sheet's Kind select: an unset entry labelled `none` (every kind's row greyed), then each kind its Items name, by
 * name; null when they name none.
 */
export function variantSelect(items, none) {
  const variants = creatureVariants(items);
  return variants.length ? {"": none, ...Object.fromEntries(variants.map(value => [value, value.charAt(0).toUpperCase() + value.slice(1)]))}
    : null;
}
