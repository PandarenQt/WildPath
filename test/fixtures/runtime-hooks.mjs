import assert from "node:assert/strict";

/** The least of Foundry's `game` the runtime registers for: the active GM's client. */
export const hookGame = () => ({user: {id: "gm", isGM: true}, users: {activeGM: {id: "gm"}}, socket: {on() {}, emit() {}}, i18n: {localize: key => key}});

/** The handlers the real runtime registers for `game` on Foundry's Hooks, by hook name. Set the globals its import needs before the call. */
export async function runtimeHooks(game) {
  const {registerFoundryV14MultiplayerResolution} = await import("../../module/resolvers/foundry-multiplayer-runtime.mjs");
  const handlers = {};
  const had = "Hooks" in globalThis;
  const previous = globalThis.Hooks;
  globalThis.Hooks = {callAll() { return false; }, on(name, fn) { (handlers[name] ??= []).push(fn); }};
  try {
    assert.equal(registerFoundryV14MultiplayerResolution({game}).ok, true);
  } finally {
    if ( had ) globalThis.Hooks = previous;
    else delete globalThis.Hooks;
  }
  return handlers;
}
