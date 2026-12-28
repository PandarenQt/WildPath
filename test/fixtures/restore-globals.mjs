/** Puts these globals back as they are now when the test ends. */
export function restoreGlobals(t, ...keys) {
  const saved = Object.fromEntries(keys.map(key => [key, globalThis[key]]));
  t.after(() => { for ( const key of keys ) globalThis[key] = saved[key]; });
}
/** Sets these globals until the test ends; once per global in a test. */
export function setGlobals(t, values) {
  restoreGlobals(t, ...Object.keys(values));
  Object.assign(globalThis, values);
}
