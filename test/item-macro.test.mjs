import {test} from "node:test";
import assert from "node:assert/strict";
import {HOTBAR_DRAG, onHotbarDrop, useItem} from "../module/applications/item-macro.mjs";

test("a creature's Action dropped on the hotbar becomes a macro that uses it; anything else is Foundry's", async t => {
  const before = Object.fromEntries(["game", "ui", "fromUuid", "fromUuidSync", "Macro"].map(key => [key, globalThis[key]]));
  t.after(() => Object.assign(globalThis, before));
  const used = [];
  const warned = [];
  const assigned = [];
  // Another user's macro for the same Action is theirs to delete, so it is not taken.
  const macros = [{command: 'await game.wildpath.useItem("Actor.pia.Item.bolt");', isOwner: true, isAuthor: false}];
  const actor = {id: "pia"};
  const documents = {
    "Actor.pia.Item.bolt": {uuid: "Actor.pia.Item.bolt", type: "action", name: "Fire Bolt", img: "bolt.webp", actor, use: async ({aim}) => { used.push(aim ? "bolt, aimed" : "bolt"); return true; }},
    "Actor.pia.Item.rope": {type: "gear", name: "Rope", actor},
    "Item.bolt": {type: "action", name: "Fire Bolt", actor: null},
    "Compendium.wildpath.srd-items.Item.bolt": {type: "action", name: "Fire Bolt"}
  };
  Object.assign(globalThis, {fromUuidSync: uuid => documents[uuid] ?? null, fromUuid: async uuid => documents[uuid] ?? null,
    Macro: {implementation: {create: async data => { const macro = {...data, isAuthor: true}; macros.push(macro); return macro; }}},
    ui: {notifications: {warn: text => warned.push(text)}},
    game: {macros, i18n: {localize: key => key}, user: {assignHotbarMacro: async (macro, slot) => { assigned.push([macro.name, slot]); }}}});
  for ( const data of [{type: "Item", uuid: "Actor.pia.Item.rope"}, {type: "Item", uuid: "Item.bolt"}, {type: "Item"},
    {type: "Item", uuid: "Compendium.wildpath.srd-items.Item.bolt"}, {type: "Actor", uuid: "Actor.pia.Item.bolt"}, {}] ) {
    assert.equal(onHotbarDrop(null, data, 1), undefined, JSON.stringify(data));
  }
  const drop = {type: "Item", uuid: "Actor.pia.Item.bolt"};
  assert.equal(onHotbarDrop(null, drop, 3), false, "answered at once, as the hook needs");
  await new Promise(resolve => setImmediate(resolve));
  onHotbarDrop(null, {...drop, type: HOTBAR_DRAG}, 4);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(assigned, [["Fire Bolt", 3], ["Fire Bolt", 4]]);
  assert.equal(macros.length, 2, "the same Action's macro is used again");
  // As Foundry runs it.
  globalThis.game.wildpath = {useItem};
  const AsyncFunction = (async () => {}).constructor;
  await new AsyncFunction(macros[1].command)();
  assert.deepEqual(used, ["bolt, aimed"], "with nobody targeted, its user clicks them");
  delete documents["Actor.pia.Item.bolt"];
  await new AsyncFunction(macros[1].command)();
  assert.deepEqual([used, warned], [["bolt, aimed"], ["WILDPATH.ITEM.MacroGone"]]);
});
