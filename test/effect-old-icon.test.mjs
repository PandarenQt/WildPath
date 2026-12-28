import {test} from "node:test";
import assert from "node:assert/strict";

globalThis.ActiveEffect = class { static migrateData(source) { return source; } };
const {default: WildPathActiveEffect} = await import("../module/documents/active-effect.mjs");

test("an effect with a picture of the dnd5e system shows one of Foundry's own; every other picture stays", () => {
  const img = path => WildPathActiveEffect.migrateData({img: path}, {}).img;
  assert.equal(img("systems/dnd5e/icons/svg/abilities/strength.svg"), "icons/svg/aura.svg");
  assert.equal(img("icons/magic/fire.webp"), "icons/magic/fire.webp");
  assert.equal(img(null), null);
  assert.deepEqual(WildPathActiveEffect.migrateData({name: "x"}, {}), {name: "x"}, "a partial update gains nothing");
});
