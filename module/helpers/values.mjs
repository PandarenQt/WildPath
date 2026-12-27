/** A plain copy through JSON, which drops what JSON can't hold; nothing for nothing. */
export function clonePlain(value) {
  if ( value == null ) return value;
  return JSON.parse(JSON.stringify(value));
}

/** The number a value reads as, else null. A blank text is no number. */
export function finiteNumber(value) {
  if ( value == null || value === "" ) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** The trimmed text of a value, null when there is none. */
export function stringOrNull(value) {
  if ( value == null ) return null;
  const string = String(value).trim();
  return string ? string : null;
}

/** An array as it is, anything else as its one member, nothing as none. A Set is one member. */
export function normalizeArray(value) {
  if ( value == null ) return [];
  return Array.isArray(value) ? value : [value];
}

/** The different texts of one value or an array, blanks left out. */
export function uniqueStrings(values) {
  return [...new Set(normalizeArray(values).filter(value => value != null && value !== "").map(String))];
}
