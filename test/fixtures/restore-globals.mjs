/** Puts these globals back as they are now when the test ends. */
export function restoreGlobals(t, ...keys) {
  const saved = Object.fromEntries(keys.map(key => [key, globalThis[key]]));
  t.after(() => { for ( const key of keys ) globalThis[key] = saved[key]; });
}
