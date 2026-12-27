/** What the builder forms (action-builder, rule-builder, trigger-builder) read and write their rows with. */
type Data = Record<string, any>;

/** `{0: {...}, 1: {...}}` (a form's rows) or an array, as an array in index order. */
export function rowsOf(value: unknown): Data[] {
  if ( Array.isArray(value) ) return value;
  if ( !value || (typeof value !== "object") ) return [];
  return Object.keys(value).filter(key => /^\d+$/.test(key)).sort((a, b) => Number(a) - Number(b)).map(key => (value as Data)[key]);
}

/** A form value as compared: "", null and undefined are all empty, and numeric text is its number. */
export function loose(value: unknown) {
  if ( (value === undefined) || (value === null) || (value === "") ) return null;
  if ( (typeof value === "string") && value.trim() && Number.isFinite(Number(value)) ) return Number(value);
  return value;
}

export const number = (value: unknown) => (loose(value) === null || !Number.isFinite(Number(value)) ? null : Number(value));
export const clone = <T,>(value: T): T => (value === undefined ? value : JSON.parse(JSON.stringify(value)));

/** An id not yet used in `rows`: `<prefix>-<n>`. */
export function nextRowId(rows: ReadonlyArray<{id?: unknown}>, prefix: string) {
  const used = new Set(rows.map(row => row?.id));
  let index = rows.length + 1;
  while ( used.has(`${prefix}-${index}`) ) index += 1;
  return `${prefix}-${index}`;
}
