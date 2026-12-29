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

/** The trimmed text of a value, `fallback` when there is none. */
export function stringOrDefault(value, fallback) {
  return stringOrNull(value) ?? fallback;
}

/** An id as a label: "bonus-action" is "Bonus Action". */
export function labelFromId(id) {
  return String(id ?? "unknown")
    .split(/[.\-_]/)
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/** What is at a dotted `path` in nested data, undefined where the way there ends. */
export function resolvePath(object, path) {
  return String(path ?? "").split(".").filter(Boolean)
    .reduce((value, key) => value?.[key], object);
}

/** Whether a value is an object written as data, no array and no class's instance. */
export function isPlainObject(value) {
  return (typeof value === "object") && (value !== null) && (Object.getPrototypeOf(value) === Object.prototype);
}

/**
 * The first thing within `value` that plain JSON data can't hold (a function, an instance of a class, a number that is not
 * finite, a circle), as `{path, reason}` with its path from `path`, or null. `data` words what it had to be;
 * `nullPrototype`: an object without a prototype passes.
 */
export function findNonPlainData(value, path, {data="plain JSON-serializable data", nullPrototype=false}={}) {
  const ancestors = new Set();
  // Only a failure builds its path, as it is passed back up.
  const issueIn = entry => {
    if ( entry == null ) return null;
    const type = typeof entry;
    if ( (type === "string") || (type === "boolean") || Number.isFinite(entry) ) return null;
    if ( type === "number" ) return {keys: [], says: `must be finite ${data}.`};
    if ( type !== "object" ) return {keys: [], says: `must be ${data}, not ${type}.`};
    if ( ancestors.has(entry) ) return {keys: [], says: "must not contain circular references."};
    if ( !Array.isArray(entry) && !isPlainObject(entry) && !(nullPrototype && (Object.getPrototypeOf(entry) === null)) ) {
      return {keys: [], says: `must be ${data}.`};
    }
    ancestors.add(entry);
    for ( const key of Object.keys(entry) ) {
      const issue = issueIn(entry[key]);
      if ( issue ) return {...issue, keys: [key, ...issue.keys]};
    }
    ancestors.delete(entry);
    return null;
  };
  const issue = issueIn(value);
  if ( !issue ) return null;
  const at = [path, ...issue.keys].join(".");
  return {path: at, reason: `${at} ${issue.says}`};
}

/** A copy of plain data that keeps what is undefined in it; throws where it holds anything else, naming its path. */
export function clonePlainData(value, path="value") {
  const issue = findNonPlainData(value, path, {data: "plain serializable data"});
  if ( issue ) throw new TypeError(issue.reason);
  const copy = entry => {
    if ( (entry == null) || (typeof entry !== "object") ) return entry;
    return Array.isArray(entry) ? entry.map(copy) : Object.fromEntries(Object.entries(entry).map(([key, inner]) => [key, copy(inner)]));
  };
  return copy(value);
}

/** An Item's identifier, else its name as one ("Fighter" is "fighter"). */
export const identifierOf = item => item.system?.identifier || String(item.name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
