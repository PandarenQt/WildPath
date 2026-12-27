import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";

/*
 * Every module the system starts with, and those it loads later, imports what the others export: a renamed export that
 * no other test loads would stop the whole system from starting. Foundry is a stub any name can be read from.
 */
function anything() {
  class Stub {}
  return new Proxy(Stub, {
    get(target, key) {
      if ( key === "prototype" ) return target.prototype;
      if ( key === Symbol.toPrimitive ) return () => "";
      if ( key === Symbol.iterator ) return function*() {};
      return (key === "then") ? undefined : (target[key] ??= anything());
    },
    apply: () => anything()
  });
}
const hooks = [];
Object.assign(globalThis, {foundry: anything(), CONFIG: anything(), CONST: anything(), game: {}, ui: {}, canvas: {},
  Hooks: {on() {}, once: name => hooks.push(name)}});
for ( const name of ["Actor", "Item", "ActiveEffect", "Combat", "Combatant", "TokenDocument", "ChatMessage", "Roll"] ) globalThis[name] = anything();

const root = new URL("../", import.meta.url);

test("the system's start file loads", async () => {
  const {esmodules} = JSON.parse(readFileSync(new URL("system.json", root), "utf8"));
  assert.ok(esmodules.length);
  for ( const file of esmodules ) await import(new URL(file, root));
  assert.ok(hooks.includes("init") && hooks.includes("ready"), "it registers what starts the system");
});

test("every other module of the system loads", async () => {
  const files = readdirSync(new URL("module/", root), {recursive: true}).map(file => file.replaceAll("\\", "/"))
    .filter(file => file.endsWith(".mjs"));
  assert.ok(files.length > 100);
  const broken = [];
  for ( const file of files ) await import(new URL(`module/${file}`, root)).catch(error => broken.push(`${file}: ${error.message}`));
  assert.deepEqual(broken, []);
});
